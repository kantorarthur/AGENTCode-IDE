#include "agentcore/text_scan.hpp"

#include <algorithm>
#include <bit>
#include <thread>
#include <vector>

#if defined(__x86_64__) || defined(_M_X64) || defined(__i386__) || defined(_M_IX86)
#define AGENTCORE_X86 1
#include <immintrin.h>
#if defined(_MSC_VER) && !defined(__clang__)
#include <intrin.h>
#define AGENTCORE_TARGET_AVX2
#else
#define AGENTCORE_TARGET_AVX2 __attribute__((target("avx2")))
#endif
#endif

namespace agentcore
{

namespace
{

#if defined(AGENTCORE_X86)
bool detectAvx2() noexcept
{
#if defined(_MSC_VER) && !defined(__clang__)
    int info[4] = {};
    __cpuid(info, 0);
    if(info[0] < 7)
        return false;

    __cpuid(info, 1);
    const bool osSavesYmm = (info[2] & (1 << 27)) != 0;
    const bool hasAvx = (info[2] & (1 << 28)) != 0;
    if(!osSavesYmm || !hasAvx)
        return false;
    if((_xgetbv(0) & 0x6) != 0x6)
        return false;

    __cpuidex(info, 7, 0);
    return (info[1] & (1 << 5)) != 0;
#else
    __builtin_cpu_init();
    return __builtin_cpu_supports("avx2") != 0;
#endif
}
#endif

} // namespace

bool cpuHasAvx2() noexcept
{
#if defined(AGENTCORE_X86)
    static const bool hasAvx2 = detectAvx2();
    return hasAvx2;
#else
    return false;
#endif
}

ScanBackend activeScanBackend() noexcept
{
    return cpuHasAvx2() ? ScanBackend::Avx2 : ScanBackend::Scalar;
}

TextStats scanTextScalar(std::string_view text, bool previousIsWord) noexcept
{
    TextStats stats;
    stats.bytes = text.size();

    // Branch-free: every comparison is added as 0 or 1, so random text
    // does not cause branch mispredictions.
    for(const char character : text)
    {
        const auto byte = static_cast<unsigned char>(character);
        const ByteClass byteClass = byteClassTable[byte];
        const bool isWord = byteClass == ByteClass::Word;
        stats.lines += byte == '\n';
        stats.wordBytes += isWord;
        stats.wordRuns += isWord && !previousIsWord;
        stats.punctuation += byteClass == ByteClass::Punctuation;
        stats.nonAscii += byteClass == ByteClass::NonAscii;
        previousIsWord = isWord;
    }
    return stats;
}

#if defined(AGENTCORE_X86)

namespace
{

// Unsigned range check for 32 bytes at once: (byte - low) <= (high - low).
AGENTCORE_TARGET_AVX2 inline __m256i inRange(__m256i bytes, char low, char high) noexcept
{
    const __m256i shifted = _mm256_sub_epi8(bytes, _mm256_set1_epi8(low));
    const __m256i limit = _mm256_set1_epi8(static_cast<char>(high - low));
    return _mm256_cmpeq_epi8(_mm256_min_epu8(shifted, limit), shifted);
}

AGENTCORE_TARGET_AVX2 inline uint32_t toMask(__m256i lanes) noexcept
{
    return static_cast<uint32_t>(_mm256_movemask_epi8(lanes));
}

} // namespace

AGENTCORE_TARGET_AVX2 TextStats scanTextAvx2(std::string_view text, bool previousIsWord) noexcept
{
    const char* data = text.data();
    const size_t size = text.size();

    const __m256i newline = _mm256_set1_epi8('\n');
    const __m256i space = _mm256_set1_epi8(' ');
    const __m256i underscore = _mm256_set1_epi8('_');
    const __m256i lowerCaseBit = _mm256_set1_epi8(0x20);

    uint64_t lines = 0;
    uint64_t wordBytes = 0;
    uint64_t wordRuns = 0;
    uint64_t punctuation = 0;
    uint64_t nonAscii = 0;

    uint32_t carry = previousIsWord ? 1u : 0u;
    size_t offset = 0;

    for(; offset + 32 <= size; offset += 32)
    {
        const __m256i bytes = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(data + offset));

        // OR-ing 0x20 folds 'A'..'Z' onto 'a'..'z'; no other byte lands in that range.
        const __m256i letters = inRange(_mm256_or_si256(bytes, lowerCaseBit), 'a', 'z');
        const __m256i digits = inRange(bytes, '0', '9');
        const __m256i words = _mm256_or_si256(_mm256_or_si256(letters, digits), _mm256_cmpeq_epi8(bytes, underscore));
        const __m256i spaces = _mm256_or_si256(_mm256_cmpeq_epi8(bytes, space), inRange(bytes, '\t', '\r'));

        const uint32_t wordMask = toMask(words);
        const uint32_t spaceMask = toMask(spaces);
        const uint32_t highBitMask = toMask(bytes);
        const uint32_t newlineMask = toMask(_mm256_cmpeq_epi8(bytes, newline));
        const uint32_t punctuationMask = ~(wordMask | spaceMask | highBitMask);

        // A run starts where a word byte follows a non-word byte.
        const uint32_t runStarts = wordMask & ~((wordMask << 1) | carry);
        carry = wordMask >> 31;

        lines += static_cast<uint64_t>(std::popcount(newlineMask));
        wordBytes += static_cast<uint64_t>(std::popcount(wordMask));
        wordRuns += static_cast<uint64_t>(std::popcount(runStarts));
        punctuation += static_cast<uint64_t>(std::popcount(punctuationMask));
        nonAscii += static_cast<uint64_t>(std::popcount(highBitMask));
    }

    TextStats stats = scanTextScalar(text.substr(offset), carry != 0);
    stats.bytes = size;
    stats.lines += lines;
    stats.wordBytes += wordBytes;
    stats.wordRuns += wordRuns;
    stats.punctuation += punctuation;
    stats.nonAscii += nonAscii;
    return stats;
}

#else

TextStats scanTextAvx2(std::string_view text, bool previousIsWord) noexcept
{
    return scanTextScalar(text, previousIsWord);
}

#endif

namespace
{

TextStats scanChunk(std::string_view text, bool previousIsWord) noexcept
{
    if(cpuHasAvx2()) [[likely]]
        return scanTextAvx2(text, previousIsWord);
    return scanTextScalar(text, previousIsWord);
}

// Each worker writes its own cache line, so partial results never share one.
// MSVC warns (C4324) that alignas added padding; here the padding is the point.
#if defined(_MSC_VER)
#pragma warning(push)
#pragma warning(disable : 4324)
#endif
struct alignas(64) PaddedStats
{
    TextStats stats;
};
#if defined(_MSC_VER)
#pragma warning(pop)
#endif

} // namespace

TextStats scanText(std::string_view text) noexcept
{
    return scanChunk(text, false);
}

TextStats scanTextParallel(std::string_view text, size_t threadCount)
{
    if(threadCount == 0)
        threadCount = std::max<size_t>(1, std::thread::hardware_concurrency());
    if(threadCount == 1 || text.size() < parallelScanThreshold) [[likely]]
        return scanText(text);

    constexpr size_t minimumChunkBytes = size_t{1} << 20;
    const size_t chunkCount = std::min(threadCount, text.size() / minimumChunkBytes);
    const size_t chunkSize = text.size() / chunkCount;
    std::vector<PaddedStats> partials(chunkCount);

    {
        std::vector<std::jthread> workers;
        workers.reserve(chunkCount);
        for(size_t index = 0; index < chunkCount; ++index)
        {
            const size_t begin = index * chunkSize;
            const size_t end = index + 1 == chunkCount ? text.size() : begin + chunkSize;
            workers.emplace_back([&partials, text, index, begin, end]
            {
                const bool previousIsWord = begin > 0 && byteClassTable[static_cast<unsigned char>(text[begin - 1])] == ByteClass::Word;
                partials[index].stats = scanChunk(text.substr(begin, end - begin), previousIsWord);
            });
        }
    }

    TextStats total;
    for(const PaddedStats& partial : partials)
        total += partial.stats;
    return total;
}

} // namespace agentcore
