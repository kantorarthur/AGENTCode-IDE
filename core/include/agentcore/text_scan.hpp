#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>

namespace agentcore
{

// Byte-level statistics used to estimate token counts without calling a tokenizer.
struct TextStats
{
    uint64_t bytes = 0;
    uint64_t lines = 0;
    uint64_t wordRuns = 0;    // maximal runs of [A-Za-z0-9_]
    uint64_t wordBytes = 0;
    uint64_t punctuation = 0; // ASCII bytes that are neither word characters nor whitespace
    uint64_t nonAscii = 0;

    constexpr TextStats& operator+=(const TextStats& other) noexcept
    {
        bytes += other.bytes;
        lines += other.lines;
        wordRuns += other.wordRuns;
        wordBytes += other.wordBytes;
        punctuation += other.punctuation;
        nonAscii += other.nonAscii;
        return *this;
    }

    constexpr bool operator==(const TextStats&) const noexcept = default;
};

enum class ByteClass : uint8_t
{
    Space,
    Word,
    Punctuation,
    NonAscii
};

constexpr ByteClass classifyByte(unsigned char byte) noexcept
{
    if(byte >= 0x80)
        return ByteClass::NonAscii;
    if(byte == ' ' || (byte >= '\t' && byte <= '\r'))
        return ByteClass::Space;
    if((byte >= '0' && byte <= '9') || (byte >= 'A' && byte <= 'Z') || (byte >= 'a' && byte <= 'z') || byte == '_')
        return ByteClass::Word;
    return ByteClass::Punctuation;
}

// Built at compile time; the scalar scanner does one table lookup per byte.
inline constexpr std::array<ByteClass, 256> byteClassTable = []
{
    std::array<ByteClass, 256> table{};
    for(size_t index = 0; index < table.size(); ++index)
        table[index] = classifyByte(static_cast<unsigned char>(index));
    return table;
}();

static_assert(byteClassTable['a'] == ByteClass::Word);
static_assert(byteClassTable['_'] == ByteClass::Word);
static_assert(byteClassTable['\n'] == ByteClass::Space);
static_assert(byteClassTable['{'] == ByteClass::Punctuation);
static_assert(byteClassTable[0xC3] == ByteClass::NonAscii);

// Heuristic calibrated for source code: punctuation bytes usually become their own
// tokens, identifiers split roughly every six bytes, and multi-byte UTF-8 costs about
// one token per two bytes. Exact counts come from the provider's token counting API.
constexpr uint64_t estimateTokens(const TextStats& stats) noexcept
{
    return stats.punctuation + stats.wordRuns + stats.wordBytes / 6 + stats.nonAscii / 2;
}

enum class ScanBackend : uint8_t
{
    Scalar,
    Avx2
};

bool cpuHasAvx2() noexcept;
ScanBackend activeScanBackend() noexcept;

// previousIsWord carries run state across chunk boundaries.
TextStats scanTextScalar(std::string_view text, bool previousIsWord = false) noexcept;

// Precondition: cpuHasAvx2(). Falls back to scanTextScalar on non-x86 builds.
TextStats scanTextAvx2(std::string_view text, bool previousIsWord = false) noexcept;

// Picks the fastest backend available on this CPU.
TextStats scanText(std::string_view text) noexcept;

// Splits large inputs across threads. Small inputs run on the calling thread,
// because starting threads costs more than scanning a few megabytes.
TextStats scanTextParallel(std::string_view text, size_t threadCount = 0);

inline constexpr size_t parallelScanThreshold = size_t{8} << 20;

} // namespace agentcore
