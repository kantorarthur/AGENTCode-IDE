#pragma once

#include "agentcore/forecast.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

enum class LintSeverity : uint8_t
{
    Info,
    Warning
};

struct LintIssue
{
    std::string_view ruleId;
    LintSeverity severity = LintSeverity::Info;
    std::string message;
    std::string suggestion; // text the UI appends to the prompt when the user clicks Apply
};

struct LintContext
{
    std::vector<std::string> languages;  // version labels from the detected profiles, e.g. "C++23", "Python 3.12"
    std::vector<std::string> extensions; // source extensions of the detected profiles; empty = C/C++ defaults
    std::vector<std::string> knownFiles; // relative paths in the project
    std::string cxxStandard;             // older callers: "23" is treated like languages = {"C++23"}
};

constexpr char asciiLower(char character) noexcept
{
    return character >= 'A' && character <= 'Z' ? static_cast<char>(character - 'A' + 'a') : character;
}

// needle must already be lower case.
constexpr bool containsInsensitive(std::string_view haystack, std::string_view needle) noexcept
{
    if(needle.empty())
        return true;
    if(needle.size() > haystack.size())
        return false;

    const auto match = std::search(haystack.begin(), haystack.end(), needle.begin(), needle.end(),
        [](char left, char right) { return asciiLower(left) == right; });
    return match != haystack.end();
}

template <size_t Count>
constexpr bool containsAny(std::string_view text, const std::array<std::string_view, Count>& needles) noexcept
{
    // Short-circuits on the first hit.
    return std::ranges::any_of(needles, [text](std::string_view needle) { return containsInsensitive(text, needle); });
}

static_assert(containsInsensitive("Make It FASTER", "faster"));
static_assert(!containsInsensitive("slow", "faster"));

TaskKind classifyTask(std::string_view prompt) noexcept;

std::vector<LintIssue> lintPrompt(std::string_view prompt, const LintContext& context);

} // namespace agentcore
