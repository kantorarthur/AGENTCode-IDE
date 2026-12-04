#include "agentcore/text_scan.hpp"

#include <gtest/gtest.h>

#include <random>
#include <string>

namespace agentcore
{
namespace
{

std::string randomText(size_t size, uint32_t seed)
{
    // Mix of identifiers, punctuation, whitespace and UTF-8 so every byte class shows up.
    constexpr std::string_view alphabet = "abcXYZ019_ \n\t{}();:<>=+-*/&|\"'#\xC3\xA9\xE2\x82\xAC";
    std::mt19937 generator(seed);
    std::uniform_int_distribution<size_t> pick(0, alphabet.size() - 1);
    std::string text(size, ' ');
    for(char& character : text)
        character = alphabet[pick(generator)];
    return text;
}

TEST(TextScan, CountsSimpleCode)
{
    const TextStats stats = scanTextScalar("int main()\n{\n    return 0;\n}\n");
    EXPECT_EQ(stats.lines, 4u);
    EXPECT_EQ(stats.wordRuns, 4u); // int, main, return, 0
    EXPECT_EQ(stats.punctuation, 5u); // ( ) { ; }
    EXPECT_EQ(stats.nonAscii, 0u);
}

TEST(TextScan, Avx2MatchesScalarOnRandomInput)
{
    if(!cpuHasAvx2())
        GTEST_SKIP() << "CPU has no AVX2";

    for(uint32_t seed = 0; seed < 50; ++seed)
    {
        // Sizes around the 32-byte block edge exercise the scalar tail.
        const std::string text = randomText(seed * 37 + 1, seed);
        EXPECT_EQ(scanTextAvx2(text), scanTextScalar(text)) << "seed " << seed;
    }
}

TEST(TextScan, Avx2CarriesWordRunsAcrossBlocks)
{
    if(!cpuHasAvx2())
        GTEST_SKIP() << "CPU has no AVX2";

    const std::string text(100, 'a');
    EXPECT_EQ(scanTextAvx2(text).wordRuns, 1u);
    EXPECT_EQ(scanTextAvx2(text, true).wordRuns, 0u);
}

TEST(TextScan, ParallelMatchesSingleThread)
{
    const std::string text = randomText(parallelScanThreshold + 12345, 7);
    EXPECT_EQ(scanTextParallel(text, 4), scanText(text));
}

TEST(TextScan, EstimateIsReasonableForCode)
{
    const std::string code = "for(size_t index = 0; index < values.size(); ++index)\n    total += values[index];\n";
    const uint64_t tokens = estimateTokens(scanText(code));
    EXPECT_GT(tokens, 20u);
    EXPECT_LT(tokens, 45u);
}

} // namespace
} // namespace agentcore
