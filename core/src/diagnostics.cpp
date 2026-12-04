#include "agentcore/diagnostics.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>

namespace agentcore
{

namespace
{

struct LevelMarker
{
    std::string_view text;
    DiagnosticLevel level;
};

constexpr std::array<LevelMarker, 4> gccMarkers{{
    {": fatal error: ", DiagnosticLevel::Error},
    {": error: ", DiagnosticLevel::Error},
    {": warning: ", DiagnosticLevel::Warning},
    {": note: ", DiagnosticLevel::Note},
}};

constexpr std::array<LevelMarker, 3> msvcMarkers{{
    {"): fatal error ", DiagnosticLevel::Error},
    {"): error ", DiagnosticLevel::Error},
    {"): warning ", DiagnosticLevel::Warning},
}};

constexpr bool parseNumber(std::string_view text, uint32_t& value) noexcept
{
    if(text.empty())
        return false;
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
    return error == std::errc() && end == text.data() + text.size();
}

constexpr std::string_view trim(std::string_view text) noexcept
{
    while(!text.empty() && (text.front() == ' ' || text.front() == '\t'))
        text.remove_prefix(1);
    while(!text.empty() && (text.back() == ' ' || text.back() == '\t'))
        text.remove_suffix(1);
    return text;
}

// "path:line:col" or "path:line". Drive letters ("C:\...") stay in the path because we split from the right.
void parseGccLocation(std::string_view prefix, Diagnostic& diagnostic)
{
    const size_t lastColon = prefix.rfind(':');
    if(lastColon != std::string_view::npos && parseNumber(prefix.substr(lastColon + 1), diagnostic.line))
    {
        const std::string_view rest = prefix.substr(0, lastColon);
        const size_t previousColon = rest.rfind(':');
        uint32_t lineNumber = 0;
        if(previousColon != std::string_view::npos && parseNumber(rest.substr(previousColon + 1), lineNumber))
        {
            diagnostic.column = diagnostic.line;
            diagnostic.line = lineNumber;
            diagnostic.file = std::string(rest.substr(0, previousColon));
            return;
        }
        diagnostic.file = std::string(rest);
        return;
    }
    diagnostic.line = 0;
    diagnostic.file = std::string(prefix);
}

bool tryParseGcc(std::string_view line, Diagnostic& diagnostic)
{
    for(const LevelMarker& marker : gccMarkers)
    {
        const size_t position = line.find(marker.text);
        if(position == std::string_view::npos || position == 0)
            continue;

        diagnostic.level = marker.level;
        parseGccLocation(line.substr(0, position), diagnostic);

        std::string_view message = line.substr(position + marker.text.size());
        const size_t flagStart = message.rfind(" [-W");
        if(flagStart != std::string_view::npos && message.ends_with(']'))
        {
            diagnostic.flag = std::string(message.substr(flagStart + 2, message.size() - flagStart - 3));
            message = message.substr(0, flagStart);
        }
        diagnostic.message = std::string(message);
        return true;
    }
    return false;
}

bool tryParseMsvc(std::string_view line, Diagnostic& diagnostic)
{
    for(const LevelMarker& marker : msvcMarkers)
    {
        const size_t position = line.find(marker.text);
        if(position == std::string_view::npos)
            continue;

        const std::string_view location = line.substr(0, position);
        const size_t openParen = location.rfind('(');
        if(openParen == std::string_view::npos)
            return false;

        const std::string_view numbers = location.substr(openParen + 1);
        const size_t comma = numbers.find(',');
        if(!parseNumber(numbers.substr(0, comma), diagnostic.line))
            return false;
        if(comma != std::string_view::npos)
            parseNumber(numbers.substr(comma + 1), diagnostic.column);

        diagnostic.file = std::string(location.substr(0, openParen));
        diagnostic.level = marker.level;

        const std::string_view rest = line.substr(position + marker.text.size());
        const size_t colon = rest.find(": ");
        diagnostic.flag = std::string(rest.substr(0, colon));
        diagnostic.message = colon == std::string_view::npos ? std::string() : std::string(rest.substr(colon + 2));
        return true;
    }
    return false;
}

// A path that names a source file: no spaces, and a short alphanumeric extension.
bool looksLikeSourcePath(std::string_view path) noexcept
{
    if(path.empty() || path.find(' ') != std::string_view::npos)
        return false;
    const size_t slash = path.find_last_of("/\\");
    const std::string_view name = slash == std::string_view::npos ? path : path.substr(slash + 1);
    const size_t dot = name.rfind('.');
    if(dot == std::string_view::npos || dot == 0 || name.size() - dot - 1 == 0 || name.size() - dot - 1 > 8)
        return false;
    return std::ranges::all_of(name.substr(dot + 1), [](char character) { return std::isalnum(static_cast<unsigned char>(character)) != 0; });
}

// Tools that print "file:line:col: message" with no level, such as Go ("./main.go:2:15: declared and not used")
// and go vet ("vet: ./main.go:2:15: ..."). Indented messages are context lines ("   required from here").
bool tryParseUnlevelled(std::string_view line, Diagnostic& diagnostic)
{
    if(line.starts_with("vet: "))
        line.remove_prefix(5);
    const size_t separator = line.find(": ");
    if(separator == std::string_view::npos)
        return false;

    parseGccLocation(line.substr(0, separator), diagnostic);
    if(diagnostic.line == 0 || !looksLikeSourcePath(diagnostic.file))
        return false;

    const std::string_view message = line.substr(separator + 2);
    diagnostic.level = message.starts_with(' ') ? DiagnosticLevel::Note : DiagnosticLevel::Error;
    diagnostic.message = std::string(trim(message));
    return !diagnostic.message.empty();
}

std::string_view textAfter(std::string_view line, std::string_view marker) noexcept
{
    const size_t position = line.find(marker);
    return position == std::string_view::npos ? std::string_view() : line.substr(position + marker.size());
}

} // namespace

// Maven's compiler plugin: "[ERROR] /C:/src/Main.java:[13,47] package x does not exist".
bool tryParseMaven(std::string_view line, Diagnostic& diagnostic)
{
    if(line.starts_with("[ERROR] "))
    {
        diagnostic.level = DiagnosticLevel::Error;
        line.remove_prefix(8);
    }
    else if(line.starts_with("[WARNING] "))
    {
        diagnostic.level = DiagnosticLevel::Warning;
        line.remove_prefix(10);
    }
    else
        return false;

    const size_t open = line.find(":[");
    const size_t close = line.find("] ", open == std::string_view::npos ? 0 : open);
    if(open == std::string_view::npos || close == std::string_view::npos)
        return false;
    std::string_view path = line.substr(0, open);
    // Maven writes Windows paths as URIs: "/C:/Users/...".
    if(path.size() > 3 && path[0] == '/' && path[2] == ':')
        path.remove_prefix(1);
    if(!looksLikeSourcePath(path))
        return false;

    const std::string_view position = line.substr(open + 2, close - open - 2);
    const size_t comma = position.find(',');
    if(!parseNumber(position.substr(0, comma), diagnostic.line))
        return false;
    if(comma != std::string_view::npos)
        parseNumber(position.substr(comma + 1), diagnostic.column);
    diagnostic.file = std::string(path);
    diagnostic.message = std::string(trim(line.substr(close + 2)));
    return !diagnostic.message.empty();
}

BuildReport parseCompilerOutput(std::string_view log)
{
    BuildReport report;
    forEachLine(log, [&report](std::string_view line)
    {
        Diagnostic diagnostic;
        if(line.starts_with('[') && tryParseMaven(line, diagnostic))
        {
            report.errors += diagnostic.level == DiagnosticLevel::Error;
            report.warnings += diagnostic.level == DiagnosticLevel::Warning;
            report.diagnostics.push_back(std::move(diagnostic));
            return;
        }
        diagnostic = Diagnostic{};

        // Most build lines are progress output; one cheap search rejects them.
        if(line.find(": ") == std::string_view::npos) [[likely]]
            return;

        if(!tryParseGcc(line, diagnostic) && !tryParseMsvc(line, diagnostic))
        {
            diagnostic = Diagnostic{};
            if(!tryParseUnlevelled(line, diagnostic))
                return;
        }

        report.errors += diagnostic.level == DiagnosticLevel::Error;
        report.warnings += diagnostic.level == DiagnosticLevel::Warning;
        report.diagnostics.push_back(std::move(diagnostic));
    });
    return report;
}

SanitizerReport parseSanitizerOutput(std::string_view log)
{
    SanitizerReport report;
    forEachLine(log, [&report](std::string_view line)
    {
        if(line.find("Sanitizer") == std::string_view::npos && line.find("runtime error: ") == std::string_view::npos) [[likely]]
            return;

        std::string_view kind;
        if(const std::string_view address = textAfter(line, "ERROR: AddressSanitizer: "); !address.empty())
            kind = address.substr(0, address.find(' '));
        else if(line.find("ERROR: LeakSanitizer: ") != std::string_view::npos)
            kind = "memory leak";
        else if(const std::string_view thread = textAfter(line, "WARNING: ThreadSanitizer: "); !thread.empty())
            kind = thread.substr(0, thread.find(" ("));
        else if(const std::string_view undefined = textAfter(line, "runtime error: "); !undefined.empty())
            kind = undefined.substr(0, undefined.find(':'));
        else if(line.starts_with("SUMMARY: ") && report.firstSummary.empty())
        {
            report.firstSummary = std::string(line);
            return;
        }
        else
            return;

        if(report.reportCount++ == 0)
        {
            report.firstKind = std::string(trim(kind));
            if(line.find("runtime error: ") != std::string_view::npos)
                report.firstSummary = std::string(trim(line));
        }
    });
    return report;
}

TestReport parseCtestOutput(std::string_view log)
{
    TestReport report;
    bool readingFailures = false;
    forEachLine(log, [&report, &readingFailures](std::string_view line)
    {
        if(readingFailures)
        {
            const std::string_view trimmed = trim(line);
            const size_t dash = trimmed.find(" - ");
            if(trimmed.empty() || dash == std::string_view::npos)
            {
                readingFailures = false;
                return;
            }
            const std::string_view rest = trimmed.substr(dash + 3);
            report.failedTests.emplace_back(trim(rest.substr(0, rest.rfind(" ("))));
            return;
        }

        if(line.find("The following tests FAILED:") != std::string_view::npos)
        {
            readingFailures = true;
            return;
        }

        // "96% tests passed, 2 tests failed out of 48"
        const size_t failedPosition = line.find(" tests failed out of ");
        if(failedPosition == std::string_view::npos || line.find("tests passed, ") == std::string_view::npos)
            return;

        const std::string_view beforeFailed = line.substr(0, failedPosition);
        const size_t numberStart = beforeFailed.rfind(' ') + 1;
        const std::string_view totalText = trim(line.substr(failedPosition + std::string_view(" tests failed out of ").size()));
        if(parseNumber(beforeFailed.substr(numberStart), report.failed) && parseNumber(totalText, report.total))
        {
            report.found = true;
            report.passed = report.total - report.failed;
        }
    });
    return report;
}

} // namespace agentcore
