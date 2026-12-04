#pragma once

#include "agentcore/pricing.hpp"

#include <cstdint>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

enum class TaskKind : uint8_t
{
    General,
    Optimize,
    BugFix,
    Refactor,
    Tests
};

constexpr std::string_view toString(TaskKind kind) noexcept
{
    switch(kind)
    {
    case TaskKind::Optimize:
        return "optimize";
    case TaskKind::BugFix:
        return "bugfix";
    case TaskKind::Refactor:
        return "refactor";
    case TaskKind::Tests:
        return "tests";
    case TaskKind::General:
        break;
    }
    return "general";
}

constexpr TaskKind taskKindFromString(std::string_view text) noexcept
{
    if(text == "optimize")
        return TaskKind::Optimize;
    if(text == "bugfix")
        return TaskKind::BugFix;
    if(text == "refactor")
        return TaskKind::Refactor;
    if(text == "tests")
        return TaskKind::Tests;
    return TaskKind::General;
}

// One finished agent run, as recorded in .agentic_ide/runs.jsonl.
struct RunRecord
{
    std::string model;
    TaskKind taskKind = TaskKind::General;
    uint64_t promptTokens = 0; // the first request: prompt + project memory
    uint64_t inputTokens = 0;  // all requests in the run, cache reads included
    uint64_t outputTokens = 0;
    uint32_t turns = 0;
    double costUsd = 0.0;
    bool success = false;
};

class RunLog
{
public:
    // Ignores malformed lines, so a partially written log never blocks the app.
    static RunLog load(const std::filesystem::path& path);
    static bool append(const std::filesystem::path& path, const RunRecord& record);

    void add(RunRecord record);
    [[nodiscard]] const std::vector<RunRecord>& records() const noexcept { return runs; }

private:
    std::vector<RunRecord> runs;
};

struct Forecast
{
    uint64_t promptTokens = 0;
    uint64_t inputTokensLow = 0;
    uint64_t inputTokensHigh = 0;
    uint64_t outputTokensLow = 0;  // p50
    uint64_t outputTokensHigh = 0; // p90
    double costLow = 0.0;
    double costHigh = 0.0;
    size_t sampleCount = 0;
    bool fromHistory = false;
};

inline constexpr size_t minimumSamplesForHistory = 5;

// Agent runs resend their growing context every turn, so total input is modelled
// as promptTokens times a multiplier learned from past runs.
Forecast forecastRun(const RunLog& log, const ModelPricing& pricing, TaskKind kind, uint64_t promptTokens);

// Linear-interpolated percentile; values is reordered. Returns 0 for empty input.
double percentile(std::vector<double>& values, double fraction);

std::string serializeRunRecord(const RunRecord& record);

} // namespace agentcore
