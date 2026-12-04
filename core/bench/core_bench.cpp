// Each optimization in the core has a benchmark that compares it with the plain version.
// Run: ./agentcore_bench --benchmark_counters_tabular=true

#include "agentcore/diagnostics.hpp"
#include "agentcore/project_scan.hpp"
#include "agentcore/text_scan.hpp"

#include <benchmark/benchmark.h>

#include <fstream>
#include <random>
#include <string>

namespace
{

using namespace agentcore;
namespace fs = std::filesystem;

std::string syntheticSource(size_t bytes)
{
    constexpr std::string_view snippet =
        "void OrderBook::addOrder(const Order& order)\n"
        "{\n"
        "    PriceLevels& side = order.isBuy ? bidLevels : askLevels;\n"
        "    size_t index = side.findIndex(order.price);\n"
        "    if(index == PriceLevels::notFound)\n"
        "        index = side.insert(order.price);\n"
        "    side.levelAt(index).orders.push_back(order); // \xC3\xA9\n"
        "}\n";
    std::string text;
    text.reserve(bytes + snippet.size());
    while(text.size() < bytes)
        text += snippet;
    return text;
}

void setBytes(benchmark::State& state, size_t bytes)
{
    state.SetBytesProcessed(static_cast<int64_t>(state.iterations()) * static_cast<int64_t>(bytes));
}

void BM_ScanScalar(benchmark::State& state)
{
    const std::string text = syntheticSource(static_cast<size_t>(state.range(0)));
    for(auto _ : state)
        benchmark::DoNotOptimize(scanTextScalar(text));
    setBytes(state, text.size());
}
BENCHMARK(BM_ScanScalar)->Arg(64 << 10)->Arg(16 << 20);

void BM_ScanAvx2(benchmark::State& state)
{
    if(!cpuHasAvx2())
    {
        state.SkipWithError("CPU has no AVX2");
        return;
    }
    const std::string text = syntheticSource(static_cast<size_t>(state.range(0)));
    for(auto _ : state)
        benchmark::DoNotOptimize(scanTextAvx2(text));
    setBytes(state, text.size());
}
BENCHMARK(BM_ScanAvx2)->Arg(64 << 10)->Arg(16 << 20);

void BM_ScanParallel(benchmark::State& state)
{
    const std::string text = syntheticSource(64 << 20);
    for(auto _ : state)
        benchmark::DoNotOptimize(scanTextParallel(text, static_cast<size_t>(state.range(0))));
    setBytes(state, text.size());
}
BENCHMARK(BM_ScanParallel)->Arg(1)->Arg(2)->Arg(4)->UseRealTime();

void BM_ParseBuildLog(benchmark::State& state)
{
    std::string log;
    for(int index = 0; index < 50'000; ++index)
    {
        log += "[ 42%] Building CXX object src/CMakeFiles/engine.dir/file" + std::to_string(index) + ".cpp.o\n";
        if(index % 100 == 0)
            log += "/src/file.cpp:12:9: warning: unused variable 'count' [-Wunused-variable]\n";
    }
    for(auto _ : state)
        benchmark::DoNotOptimize(parseCompilerOutput(log));
    setBytes(state, log.size());
}
BENCHMARK(BM_ParseBuildLog);

class ProjectFixture : public benchmark::Fixture
{
public:
    void SetUp(const benchmark::State&) override
    {
        root = fs::temp_directory_path() / "agentcore_bench_project";
        if(fs::exists(root / "done"))
            return;
        fs::remove_all(root);
        fs::create_directories(root / "src");
        const std::string source = syntheticSource(24 << 10);
        for(int index = 0; index < 600; ++index)
            std::ofstream(root / "src" / ("file" + std::to_string(index) + ".cpp"), std::ios::binary) << source;
        std::ofstream(root / "done") << "";
    }

    fs::path root;
};

BENCHMARK_DEFINE_F(ProjectFixture, ScanProject)(benchmark::State& state)
{
    ScanOptions options;
    options.threadCount = static_cast<size_t>(state.range(0));
    for(auto _ : state)
        benchmark::DoNotOptimize(scanProject(root, options));
}
BENCHMARK_REGISTER_F(ProjectFixture, ScanProject)->Arg(1)->Arg(2)->Arg(4)->UseRealTime()->Unit(benchmark::kMillisecond);

} // namespace

BENCHMARK_MAIN();
