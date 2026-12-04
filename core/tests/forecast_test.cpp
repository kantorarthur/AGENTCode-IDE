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

TEST(Forecast, UsesDefaultsWithoutHistory)
{
    const RunLog log;
    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-opus-5-5"), TaskKind::Optimize, 10'000);
    EXPECT_FALSE(forecast.fromHistory);
    EXPECT_EQ(forecast.inputTokensLow, 40'000u);
    EXPECT_EQ(forecast.inputTokensHigh, 120'000u);
    EXPECT_LT(forecast.costLow, forecast.costHigh);
    // 40k input at $4/M + 6k output at $20/M
    EXPECT_NEAR(forecast.costLow, 0.16 + 0.12, 1e-9);
}

TEST(Forecast, LearnsFromHistory)
{
    RunLog log;
    for(uint64_t index = 1; index <= 10; ++index)
        log.add({"claude-sonnet-5-5", TaskKind::BugFix, 1'000, 1'000 * index, 500 * index, 5, 0.0, true});
    log.add({"claude-sonnet-5-5", TaskKind::BugFix, 1'000, 999'000, 999'000, 5, 0.0, false}); // failed: ignored

    const Forecast forecast = forecastRun(log, *findDefaultPricing("claude-sonnet-5-5"), TaskKind::BugFix, 2'000);
    EXPECT_TRUE(forecast.fromHistory);
    EXPECT_EQ(forecast.sampleCount, 10u);
    EXPECT_EQ(forecast.outputTokensLow, 2'750u);
    EXPECT_EQ(forecast.inputTokensLow, 11'000u);
}

TEST(Forecast, HaikuSwitchesTierForLargePrompts)
{
    const RunLog log;
    const ModelPricing& haiku = *findDefaultPricing("claude-haiku-5-5");
    const Forecast small = forecastRun(log, haiku, TaskKind::General, 10'000);
    const Forecast large = forecastRun(log, haiku, TaskKind::General, 150'000);
    // General defaults: input x2, 2,000 output tokens.
    EXPECT_NEAR(small.costLow, (20'000 * 0.10 + 2'000 * 0.50) / 1e6, 1e-12);
    EXPECT_NEAR(large.costLow, (300'000 * 0.50 + 2'000 * 2.50) / 1e6, 1e-12);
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
