#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

enum class DiagnosticLevel : uint8_t
{
    Error,
    Warning,
    Note
};

struct Diagnostic
{
    std::string file;
    uint32_t line = 0;
    uint32_t column = 0;
    DiagnosticLevel level = DiagnosticLevel::Error;
    std::string message;
    std::string flag; // -Wshadow for GCC/Clang, C4996 for MSVC
};

struct BuildReport
{
    std::vector<Diagnostic> diagnostics;
    uint32_t errors = 0;
    uint32_t warnings = 0;
};

// Understands GCC/Clang ("file:line:col: warning: text [-Wflag]")
// and MSVC ("file(line,col): warning C4996: text").
BuildReport parseCompilerOutput(std::string_view log);

struct SanitizerReport
{
    uint32_t reportCount = 0;
    std::string firstKind;    // e.g. heap-use-after-free, data race, signed integer overflow
    std::string firstSummary; // the SUMMARY line, or the first runtime error line
};

SanitizerReport parseSanitizerOutput(std::string_view log);

struct TestReport
{
    bool found = false;
    uint32_t passed = 0;
    uint32_t failed = 0;
    uint32_t total = 0;
    std::vector<std::string> failedTests;
};

// Parses the summary that ctest prints at the end of a run.
TestReport parseCtestOutput(std::string_view log);

// Calls action(line) for every line, without the trailing '\r' of Windows logs.
// string_view::find is backed by memchr, which the C library already vectorizes.
template <typename Action>
constexpr void forEachLine(std::string_view text, Action&& action)
{
    size_t start = 0;
    while(start < text.size())
    {
        size_t end = text.find('\n', start);
        if(end == std::string_view::npos)
            end = text.size();

        std::string_view line = text.substr(start, end - start);
        if(!line.empty() && line.back() == '\r')
            line.remove_suffix(1);
        action(line);
        start = end + 1;
    }
}

} // namespace agentcore
