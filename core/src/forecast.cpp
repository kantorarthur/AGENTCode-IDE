#include "agentcore/forecast.hpp"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <fstream>

namespace agentcore
{

namespace
{

struct DefaultShape
{
    uint32_t turnsLow;
    uint32_t turnsHigh;
    uint64_t growthLow; // tokens added to the context each turn: files read, command output
    uint64_t growthHigh;
    uint64_t outputLow;
    uint64_t outputHigh;
};

// Used until the user has enough runs of their own: assumptions, deliberately wide.
constexpr DefaultShape defaultShape(TaskKind kind) noexcept
{
    switch(kind)
    {
    case TaskKind::Optimize:
        return {6, 16, 3'000, 6'000, 6'000, 20'000};
    case TaskKind::BugFix:
        return {4, 12, 2'500, 5'000, 3'000, 12'000};
    case TaskKind::Refactor:
        return {5, 14, 3'000, 6'000, 6'000, 18'000};
    case TaskKind::Tests:
        return {4, 10, 2'500, 5'000, 4'000, 14'000};
    case TaskKind::General:
        break;
    }
    return {2, 8, 1'500, 3'000, 2'000, 8'000};
}

// The tokens of one run: the first request (overhead + prompt) grows by `growth` each turn.
struct RunShape
{
    uint64_t totalInput = 0;
    uint64_t newInput = 0; // each token is new once; the rest is resent context
    uint64_t largestRequest = 0;
};

constexpr RunShape shapeOf(uint64_t firstRequest, uint64_t growth, uint32_t turns) noexcept
{
    if(turns == 0)
        return {firstRequest, firstRequest, firstRequest};
    const uint64_t added = growth * (turns - 1);
    return {
        turns * firstRequest + growth * turns * (turns - 1) / 2,
        firstRequest + added,
        firstRequest + added,
    };
}

constexpr double inputRate(const ModelPricing& pricing, uint64_t largestRequest) noexcept
{
    return pricing.tierThresholdTokens != 0 && largestRequest > pricing.tierThresholdTokens ? pricing.inputPerMillionAboveTier : pricing.inputPerMillion;
}

double shapedCost(const ModelPricing& pricing, const RunShape& shape, uint64_t outputTokens, bool promptCache)
{
    if(!promptCache)
        return costUsd(pricing, shape.totalInput, outputTokens, shape.largestRequest);
    const double rate = inputRate(pricing, shape.largestRequest);
    const double resent = static_cast<double>(shape.totalInput - shape.newInput);
    const double input = (static_cast<double>(shape.newInput) * cacheWriteMultiplier + resent * cacheReadMultiplier) * rate / 1'000'000.0;
    return input + costUsd(pricing, 0, outputTokens, shape.largestRequest);
}

// What `extra` more prompt tokens than the past runs had cost over `turns` requests.
double extraPromptCost(const ModelPricing& pricing, uint64_t extra, uint32_t turns, bool promptCache)
{
    const double perToken = promptCache ? cacheWriteMultiplier + cacheReadMultiplier * static_cast<double>(turns > 0 ? turns - 1 : 0) : static_cast<double>(turns);
    return static_cast<double>(extra) * perToken * pricing.inputPerMillion / 1'000'000.0;
}

std::vector<const RunRecord*> selectSamples(const RunLog& log, std::string_view model, TaskKind kind, bool& sameModel)
{
    std::vector<const RunRecord*> ofModel;
    std::vector<const RunRecord*> anyModel;
    for(const RunRecord& record : log.records())
    {
        // Failed runs would skew the numbers.
        if(!record.success || record.taskKind != kind || record.inputTokens == 0)
            continue;
        anyModel.push_back(&record);
        if(record.model == model)
            ofModel.push_back(&record);
    }
    sameModel = ofModel.size() >= minimumSamplesForHistory;
    return sameModel ? ofModel : anyModel;
}

double percentileOf(const std::vector<const RunRecord*>& samples, double fraction, auto field)
{
    std::vector<double> values;
    values.reserve(samples.size());
    for(const RunRecord* record : samples)
        values.push_back(static_cast<double>(field(*record)));
    return percentile(values, fraction);
}

} // namespace

double percentile(std::vector<double>& values, double fraction)
{
    if(values.empty())
        return 0.0;

    const double position = fraction * static_cast<double>(values.size() - 1);
    const auto lowerIndex = static_cast<size_t>(std::floor(position));
    const double weight = position - static_cast<double>(lowerIndex);

    // Two partial selections are O(n); a full sort is not needed.
    std::ranges::nth_element(values, values.begin() + static_cast<std::ptrdiff_t>(lowerIndex));
    const double lower = values[lowerIndex];
    if(lowerIndex + 1 >= values.size() || weight == 0.0)
        return lower;

    const double upper = *std::min_element(values.begin() + static_cast<std::ptrdiff_t>(lowerIndex) + 1, values.end());
    return lower + (upper - lower) * weight;
}

Forecast forecastRun(const RunLog& log, const ModelPricing& pricing, TaskKind kind, uint64_t promptTokens, const AgentProfile& profile)
{
    Forecast forecast;
    forecast.promptTokens = promptTokens;

    bool sameModel = false;
    const std::vector<const RunRecord*> samples = selectSamples(log, pricing.id, kind, sameModel);
    forecast.sampleCount = samples.size();

    if(samples.size() < minimumSamplesForHistory)
    {
        const DefaultShape shape = defaultShape(kind);
        const uint64_t firstRequest = profile.overheadTokens + promptTokens;
        const RunShape low = shapeOf(firstRequest, shape.growthLow, shape.turnsLow);
        const RunShape high = shapeOf(firstRequest, shape.growthHigh, shape.turnsHigh);
        forecast.inputTokensLow = low.totalInput;
        forecast.inputTokensHigh = high.totalInput;
        forecast.outputTokensLow = shape.outputLow;
        forecast.outputTokensHigh = shape.outputHigh;
        forecast.costLow = shapedCost(pricing, low, shape.outputLow, profile.promptCache);
        forecast.costHigh = shapedCost(pricing, high, shape.outputHigh, profile.promptCache);
        return forecast;
    }

    forecast.fromHistory = true;
    const auto input = [](const RunRecord& record) { return record.inputTokens; };
    const auto output = [](const RunRecord& record) { return record.outputTokens; };
    const auto turnsOf = [](const RunRecord& record) { return record.turns; };
    const auto prompt = [](const RunRecord& record) { return record.promptTokens; };

    // A longer prompt than usual is resent on every turn; a shorter one changes little.
    const auto usualPrompt = static_cast<uint64_t>(percentileOf(samples, 0.5, prompt));
    const uint64_t extra = promptTokens > usualPrompt ? promptTokens - usualPrompt : 0;
    const auto turnsLow = static_cast<uint32_t>(percentileOf(samples, 0.5, turnsOf));
    const auto turnsHigh = static_cast<uint32_t>(percentileOf(samples, 0.9, turnsOf));

    forecast.inputTokensLow = static_cast<uint64_t>(percentileOf(samples, 0.5, input)) + extra * turnsLow;
    forecast.inputTokensHigh = static_cast<uint64_t>(percentileOf(samples, 0.9, input)) + extra * turnsHigh;
    forecast.outputTokensLow = static_cast<uint64_t>(percentileOf(samples, 0.5, output));
    forecast.outputTokensHigh = static_cast<uint64_t>(percentileOf(samples, 0.9, output));

    if(sameModel)
    {
        // What these runs really cost, cache and all.
        const auto cost = [](const RunRecord& record) { return record.costUsd; };
        forecast.costLow = percentileOf(samples, 0.5, cost) + extraPromptCost(pricing, extra, turnsLow, profile.promptCache);
        forecast.costHigh = percentileOf(samples, 0.9, cost) + extraPromptCost(pricing, extra, turnsHigh, profile.promptCache);
        return forecast;
    }

    // Other models' runs: their tokens at this model's prices, with input discounted by the share
    // that caching saved them (known for the models with a price list here).
    std::vector<double> paidShares;
    for(const RunRecord* record : samples)
    {
        const ModelPricing* own = findDefaultPricing(record->model);
        if(own == nullptr || record->costUsd <= 0.0)
            continue;
        const uint64_t largest = record->inputTokens / std::max<uint32_t>(record->turns, 1);
        const double fullInput = costUsd(*own, record->inputTokens, 0, largest);
        const double outputCost = costUsd(*own, 0, record->outputTokens, largest);
        if(fullInput > 0.0)
            paidShares.push_back(std::clamp((record->costUsd - outputCost) / fullInput, 0.0, 1.0));
    }
    const double paidShare = paidShares.empty() || !profile.promptCache ? 1.0 : percentile(paidShares, 0.5);
    const auto priced = [&](uint64_t inputTokens, uint64_t outputTokens, uint32_t turns)
    {
        // Context grows over the run, so the largest request is about twice the average.
        const uint64_t largest = inputTokens / std::max<uint32_t>(turns, 1) * 2;
        return costUsd(pricing, inputTokens, 0, largest) * paidShare + costUsd(pricing, 0, outputTokens, largest);
    };
    forecast.costLow = priced(forecast.inputTokensLow, forecast.outputTokensLow, turnsLow);
    forecast.costHigh = priced(forecast.inputTokensHigh, forecast.outputTokensHigh, turnsHigh);
    return forecast;
}

std::string serializeRunRecord(const RunRecord& record)
{
    const nlohmann::json json = {
        {"model", record.model},
        {"task_kind", toString(record.taskKind)},
        {"prompt_tokens", record.promptTokens},
        {"input_tokens", record.inputTokens},
        {"output_tokens", record.outputTokens},
        {"turns", record.turns},
        {"cost_usd", record.costUsd},
        {"success", record.success},
    };
    return json.dump();
}

void RunLog::add(RunRecord record)
{
    runs.push_back(std::move(record));
}

RunLog RunLog::load(const std::filesystem::path& path)
{
    RunLog log;
    std::ifstream stream(path);
    std::string line;
    while(std::getline(stream, line))
    {
        const nlohmann::json json = nlohmann::json::parse(line, nullptr, false);
        if(json.is_discarded() || !json.is_object()) [[unlikely]]
            continue;

        RunRecord record;
        record.model = json.value("model", "");
        record.taskKind = taskKindFromString(json.value("task_kind", "general"));
        record.promptTokens = json.value("prompt_tokens", uint64_t{0});
        record.inputTokens = json.value("input_tokens", uint64_t{0});
        record.outputTokens = json.value("output_tokens", uint64_t{0});
        record.turns = json.value("turns", uint32_t{0});
        record.costUsd = json.value("cost_usd", 0.0);
        record.success = json.value("success", false);
        log.add(std::move(record));
    }
    return log;
}

bool RunLog::append(const std::filesystem::path& path, const RunRecord& record)
{
    std::error_code error;
    std::filesystem::create_directories(path.parent_path(), error);
    std::ofstream stream(path, std::ios::app);
    if(!stream)
        return false;
    stream << serializeRunRecord(record) << '\n';
    return static_cast<bool>(stream);
}

} // namespace agentcore
