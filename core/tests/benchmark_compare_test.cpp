#include "agentcore/benchmark_compare.hpp"

#include <gtest/gtest.h>

namespace agentcore
{
namespace
{

TEST(BenchmarkCompare, ComputesSpeedup)
{
    constexpr std::string_view baseline = R"({"benchmarks": [
        {"name": "BM_Add", "run_type": "iteration", "cpu_time": 200.0, "time_unit": "ns"},
        {"name": "BM_Cancel", "run_type": "iteration", "cpu_time": 1.0, "time_unit": "us"},
        {"name": "BM_Removed", "run_type": "iteration", "cpu_time": 5.0, "time_unit": "ns"}]})";
    constexpr std::string_view current = R"({"benchmarks": [
        {"name": "BM_Add", "run_type": "iteration", "cpu_time": 100.0, "time_unit": "ns"},
        {"name": "BM_Cancel", "run_type": "iteration", "cpu_time": 1000.0, "time_unit": "ns"}]})";

    const std::optional<BenchmarkComparison> comparison = compareBenchmarks(baseline, current);
    ASSERT_TRUE(comparison.has_value());
    ASSERT_EQ(comparison->deltas.size(), 2u);
    EXPECT_EQ(comparison->deltas[0].name, "BM_Add");
    EXPECT_DOUBLE_EQ(comparison->deltas[0].speedupPercent, 100.0);
    EXPECT_DOUBLE_EQ(comparison->deltas[1].speedupPercent, 0.0);
    ASSERT_EQ(comparison->missingInCurrent.size(), 1u);
    EXPECT_NEAR(comparison->geometricMeanSpeedupPercent, 41.421356, 1e-5);
}

TEST(BenchmarkCompare, PrefersMeanAggregate)
{
    constexpr std::string_view run = R"({"benchmarks": [
        {"name": "BM_X/repeats:3", "run_name": "BM_X", "run_type": "iteration", "cpu_time": 300.0},
        {"name": "BM_X_mean", "run_name": "BM_X", "run_type": "aggregate", "aggregate_name": "mean", "cpu_time": 100.0}]})";
    const std::optional<BenchmarkComparison> comparison = compareBenchmarks(run, run);
    ASSERT_TRUE(comparison.has_value());
    ASSERT_EQ(comparison->deltas.size(), 1u);
    EXPECT_DOUBLE_EQ(comparison->deltas[0].baselineNanoseconds, 100.0);
}

TEST(BenchmarkCompare, RejectsInvalidJson)
{
    EXPECT_FALSE(compareBenchmarks("not json", "{}").has_value());
}

} // namespace
} // namespace agentcore
