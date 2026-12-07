#include "agentcore/forecast.hpp"

#include <gtest/gtest.h>

#include <fstream>

namespace agentcore
{
namespace
{

TEST(Percentile, InterpolatesBetweenValues)
{
    std::vector<double> values{5.0, 1.0, 3.0, 2.0, 4.0};
    EXPECT_DOUBLE_EQ(percentile(values, 0.5), 3.0);
    EXPECT_DOUBLE_EQ(percentile(values, 0.9), 4.6);
    std::vector<double> empty;
    EXPECT_DOUBLE_EQ(percentile(empty, 0.5), 0.0);
}

TEST(Forecast, CountsTheAgentsOwnShareAndTheCache)
{
    const RunLog log;
    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-opus-5-5"), TaskKind::Optimize, 10'000);
    EXPECT_FALSE(forecast.fromHistory);
    // 6 requests of 18,000 + 10,000 tokens, growing by 3,000 each turn.
    EXPECT_EQ(forecast.inputTokensLow, 6u * 28'000 + 3'000u * 15);
    // New tokens (28,000 + 15,000) written to the cache, the other 170,000 read back; 6,000 output.
    EXPECT_NEAR(forecast.costLow, (43'000 * 1.25 + 170'000 * 0.10) * 4.0 / 1e6 + 6'000 * 20.0 / 1e6, 1e-9);
    EXPECT_LT(forecast.costLow, forecast.costHigh);
    EXPECT_LT(forecast.inputTokensLow, forecast.inputTokensHigh);
}

TEST(Forecast, AShortPromptStillPaysForTheAgent)
{
    const RunLog log;
    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-sonnet-5-5"), TaskKind::General, 50);
    // Two requests, each with the agent's 18,000 tokens: not "50 tokens times two".
    EXPECT_EQ(forecast.inputTokensLow, 2u * 18'050 + 1'500u);
}

TEST(Forecast, WithoutACacheEveryTokenPaysInFull)
{
    const RunLog log;
    const ModelPricing pricing{"openrouter/qwen/qwen3-coder", "Qwen3 Coder", 0.30, 1.0};
    const Forecast forecast = forecastRun(log, pricing, TaskKind::General, 1'000, {11'000, false});
    const uint64_t input = 2u * 12'000 + 1'500u;
    EXPECT_EQ(forecast.inputTokensLow, input);
    EXPECT_NEAR(forecast.costLow, static_cast<double>(input) * 0.30 / 1e6 + 2'000 * 1.0 / 1e6, 1e-12);
}

TEST(Forecast, HaikuSwitchesTierForLargeRequests)
{
    const RunLog log;
    const ModelPricing& haiku = *findDefaultPricing("claude-haiku-5-5");
    const Forecast small = forecastRun(log, haiku, TaskKind::General, 10'000, {18'000, false});
    const Forecast large = forecastRun(log, haiku, TaskKind::General, 150'000, {18'000, false});
    // Largest request: 28,000 + 1,500 stays under 100,000; 168,000 + 1,500 goes over.
    EXPECT_NEAR(small.costLow, (static_cast<double>(small.inputTokensLow) * 0.10 + 2'000 * 0.50) / 1e6, 1e-12);
    EXPECT_NEAR(large.costLow, (static_cast<double>(large.inputTokensLow) * 0.50 + 2'000 * 2.50) / 1e6, 1e-12);
}

TEST(Forecast, UsesWhatPastRunsReallyCost)
{
    RunLog log;
    for(uint64_t index = 1; index <= 10; ++index)
        log.add({"claude-sonnet-5-5", TaskKind::BugFix, 1'000, 10'000 * index, 500 * index, 5, 0.01 * static_cast<double>(index), true});
    log.add({"claude-sonnet-5-5", TaskKind::BugFix, 1'000, 999'000, 999'000, 5, 9.0, false}); // failed: ignored

    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-sonnet-5-5"), TaskKind::BugFix, 1'000);
    EXPECT_TRUE(forecast.fromHistory);
    EXPECT_EQ(forecast.sampleCount, 10u);
    EXPECT_EQ(forecast.inputTokensLow, 55'000u);
    EXPECT_EQ(forecast.outputTokensLow, 2'750u);
    EXPECT_NEAR(forecast.costLow, 0.055, 1e-9);
    EXPECT_NEAR(forecast.costHigh, 0.091, 1e-9);

    // 4,000 more prompt tokens than usual: written once, read back on the other 4 turns.
    const Forecast longer = forecastRun(log, *findDefaultPricing("claude-sonnet-5-5"), TaskKind::BugFix, 5'000);
    EXPECT_EQ(longer.inputTokensLow, 55'000u + 4'000u * 5);
    EXPECT_NEAR(longer.costLow, 0.055 + 4'000 * (1.25 + 0.10 * 4) * 2.0 / 1e6, 1e-9);
}

TEST(Forecast, PricesOtherModelsRunsWithTheirCacheSaving)
{
    // Five Opus runs that paid a third of the full input price thanks to the cache.
    RunLog log;
    for(int index = 0; index < 5; ++index)
    {
        const double input = 300'000 * 4.0 / 1e6 / 3.0;
        const double output = 10'000 * 20.0 / 1e6;
        log.add({"claude-opus-5-5", TaskKind::Refactor, 2'000, 300'000, 10'000, 10, input + output, true});
    }
    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-sonnet-5-5"), TaskKind::Refactor, 2'000);
    EXPECT_TRUE(forecast.fromHistory);
    EXPECT_NEAR(forecast.costLow, 300'000 * 2.0 / 1e6 / 3.0 + 10'000 * 10.0 / 1e6, 1e-9);
}

TEST(RunLog, RoundTripsThroughFile)
{
    const auto path = std::filesystem::temp_directory_path() / "agentcore_runs_test" / "runs.jsonl";
    std::filesystem::remove(path);
    ASSERT_TRUE(RunLog::append(path, {"claude-opus-5-5", TaskKind::Refactor, 100, 900, 50, 3, 0.01, true}));
    {
        std::ofstream stream(path, std::ios::app);
        stream << "{broken json\n";
    }

    const RunLog log = RunLog::load(path);
    ASSERT_EQ(log.records().size(), 1u);
    EXPECT_EQ(log.records()[0].taskKind, TaskKind::Refactor);
    EXPECT_EQ(log.records()[0].inputTokens, 900u);
    std::filesystem::remove_all(path.parent_path());
}

} // namespace
} // namespace agentcore
