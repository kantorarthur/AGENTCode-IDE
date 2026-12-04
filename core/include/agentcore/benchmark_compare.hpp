#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

struct BenchmarkDelta
{
    std::string name;
    double baselineNanoseconds = 0.0;
    double currentNanoseconds = 0.0;
    double speedupPercent = 0.0; // positive means the current build is faster
};

struct BenchmarkComparison
{
    std::vector<BenchmarkDelta> deltas;
    std::vector<std::string> missingInCurrent;
    double geometricMeanSpeedupPercent = 0.0;
};

constexpr double toNanoseconds(double value, std::string_view unit) noexcept
{
    if(unit == "us")
        return value * 1e3;
    if(unit == "ms")
        return value * 1e6;
    if(unit == "s")
        return value * 1e9;
    return value;
}

static_assert(toNanoseconds(2.0, "us") == 2000.0);

// Compares two Google Benchmark JSON reports (--benchmark_format=json) by CPU time.
// Uses the "mean" aggregate when repetitions were run, otherwise the single iteration result.
// Returns std::nullopt when either input is not valid benchmark JSON.
std::optional<BenchmarkComparison> compareBenchmarks(std::string_view baselineJson, std::string_view currentJson);

} // namespace agentcore
