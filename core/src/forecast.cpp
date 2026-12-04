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
    double inputMultiplierLow;
    double inputMultiplierHigh;
    uint64_t outputLow;
    uint64_t outputHigh;
    uint32_t turnsLow;
    uint32_t turnsHigh;
};

// Used until the user has enough runs of their own. Deliberately wide.
constexpr DefaultShape defaultShape(TaskKind kind) noexcept
{
    switch(kind)
    {
    case TaskKind::Optimize:
        return {4.0, 12.0, 6'000, 20'000, 6, 16};
    case TaskKind::BugFix:
        return {3.0, 9.0, 3'000, 12'000, 4, 12};
    case TaskKind::Refactor:
        return {4.0, 10.0, 6'000, 18'000, 5, 14};
    case TaskKind::Tests:
        return {3.0, 8.0, 4'000, 14'000, 4, 10};
    case TaskKind::General:
        break;
    }
    return {2.0, 6.0, 2'000, 8'000, 2, 8};
}

// Context grows roughly linearly over the turns, so the biggest request is
// about twice the average request minus the first one.
constexpr uint64_t largestRequestTokens(uint64_t promptTokens, uint64_t totalInputTokens, uint32_t turns) noexcept
{
    if(turns == 0)
        return promptTokens;
    const uint64_t average = totalInputTokens / turns;
    return std::max(promptTokens, 2 * average > promptTokens ? 2 * average - promptTokens : 0);
}

std::vector<const RunRecord*> selectSamples(const RunLog& log, std::string_view model, TaskKind kind)
{
    std::vector<const RunRecord*> sameModel;
    std::vector<const RunRecord*> anyModel;
    for(const RunRecord& record : log.records())
    {
        // Failed runs and runs without a prompt size would skew the ratios.
        if(!record.success || record.promptTokens == 0 || record.taskKind != kind)
            continue;
        anyModel.push_back(&record);
        if(record.model == model)
            sameModel.push_back(&record);
    }
    return sameModel.size() >= minimumSamplesForHistory ? sameModel : anyModel;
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

Forecast forecastRun(const RunLog& log, const ModelPricing& pricing, TaskKind kind, uint64_t promptTokens)
{
    Forecast forecast;
    forecast.promptTokens = promptTokens;

    const std::vector<const RunRecord*> samples = selectSamples(log, pricing.id, kind);
    forecast.sampleCount = samples.size();

    double multiplierLow = 0.0;
    double multiplierHigh = 0.0;
    uint32_t turnsLow = 0;
    uint32_t turnsHigh = 0;

    if(samples.size() >= minimumSamplesForHistory)
    {
        std::vector<double> multipliers;
        std::vector<double> outputs;
        std::vector<double> turns;
        multipliers.reserve(samples.size());
        outputs.reserve(samples.size());
        turns.reserve(samples.size());

        for(const RunRecord* record : samples)
        {
            multipliers.push_back(static_cast<double>(record->inputTokens) / static_cast<double>(record->promptTokens));
            outputs.push_back(static_cast<double>(record->outputTokens));
            turns.push_back(static_cast<double>(record->turns));
        }

        multiplierLow = percentile(multipliers, 0.5);
        multiplierHigh = percentile(multipliers, 0.9);
        forecast.outputTokensLow = static_cast<uint64_t>(percentile(outputs, 0.5));
        forecast.outputTokensHigh = static_cast<uint64_t>(percentile(outputs, 0.9));
        turnsLow = static_cast<uint32_t>(percentile(turns, 0.5));
        turnsHigh = static_cast<uint32_t>(percentile(turns, 0.9));
        forecast.fromHistory = true;
    }
    else
    {
        const DefaultShape shape = defaultShape(kind);
        multiplierLow = shape.inputMultiplierLow;
        multiplierHigh = shape.inputMultiplierHigh;
        forecast.outputTokensLow = shape.outputLow;
        forecast.outputTokensHigh = shape.outputHigh;
        turnsLow = shape.turnsLow;
        turnsHigh = shape.turnsHigh;
    }

    forecast.inputTokensLow = static_cast<uint64_t>(static_cast<double>(promptTokens) * multiplierLow);
    forecast.inputTokensHigh = static_cast<uint64_t>(static_cast<double>(promptTokens) * multiplierHigh);
    forecast.costLow = costUsd(pricing, forecast.inputTokensLow, forecast.outputTokensLow, largestRequestTokens(promptTokens, forecast.inputTokensLow, turnsLow));
    forecast.costHigh = costUsd(pricing, forecast.inputTokensHigh, forecast.outputTokensHigh, largestRequestTokens(promptTokens, forecast.inputTokensHigh, turnsHigh));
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
