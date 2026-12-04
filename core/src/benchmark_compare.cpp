#include "agentcore/benchmark_compare.hpp"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <unordered_map>

namespace agentcore
{

namespace
{

using TimingTable = std::unordered_map<std::string, double>;

std::optional<TimingTable> readTimings(std::string_view text)
{
    const nlohmann::json json = nlohmann::json::parse(text, nullptr, false);
    if(json.is_discarded() || !json.contains("benchmarks") || !json["benchmarks"].is_array())
        return std::nullopt;

    TimingTable iterations;
    TimingTable means;
    for(const nlohmann::json& entry : json["benchmarks"])
    {
        if(!entry.contains("cpu_time") || !entry.contains("name"))
            continue;

        const double nanoseconds = toNanoseconds(entry["cpu_time"].get<double>(), entry.value("time_unit", "ns"));
        const std::string runType = entry.value("run_type", "iteration");
        if(runType == "aggregate")
        {
            if(entry.value("aggregate_name", "") == "mean")
                means[entry.value("run_name", entry["name"].get<std::string>())] = nanoseconds;
        }
        else
            iterations.try_emplace(entry.value("run_name", entry["name"].get<std::string>()), nanoseconds);
    }

    // Means are more stable than single iterations, so they win when both exist.
    for(auto& [name, nanoseconds] : means)
        iterations[name] = nanoseconds;
    return iterations;
}

} // namespace

std::optional<BenchmarkComparison> compareBenchmarks(std::string_view baselineJson, std::string_view currentJson)
{
    const std::optional<TimingTable> baseline = readTimings(baselineJson);
    const std::optional<TimingTable> current = readTimings(currentJson);
    if(!baseline || !current)
        return std::nullopt;

    BenchmarkComparison comparison;
    double logRatioSum = 0.0;

    for(const auto& [name, baselineNanoseconds] : *baseline)
    {
        const auto found = current->find(name);
        if(found == current->end())
        {
            comparison.missingInCurrent.push_back(name);
            continue;
        }

        const double currentNanoseconds = found->second;
        if(baselineNanoseconds <= 0.0 || currentNanoseconds <= 0.0) [[unlikely]]
            continue;

        const double ratio = baselineNanoseconds / currentNanoseconds;
        logRatioSum += std::log(ratio);
        comparison.deltas.push_back({name, baselineNanoseconds, currentNanoseconds, (ratio - 1.0) * 100.0});
    }

    std::ranges::sort(comparison.deltas, {}, &BenchmarkDelta::name);
    std::ranges::sort(comparison.missingInCurrent);
    if(!comparison.deltas.empty())
        comparison.geometricMeanSpeedupPercent = (std::exp(logRatioSum / static_cast<double>(comparison.deltas.size())) - 1.0) * 100.0;
    return comparison;
}

} // namespace agentcore
