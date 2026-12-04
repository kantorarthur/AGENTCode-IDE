#include "agentcore/reports.hpp"

#include <pugixml.hpp>

#include <algorithm>
#include <charconv>

namespace agentcore
{

namespace
{

using json = nlohmann::json;

constexpr std::string_view trimStart(std::string_view text) noexcept
{
    while(!text.empty() && (text.front() == ' ' || text.front() == '\t'))
        text.remove_prefix(1);
    return text;
}

constexpr bool parseUnsigned(std::string_view text, uint32_t& value) noexcept
{
    if(text.empty())
        return false;
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
    return error == std::errc() && end == text.data() + text.size();
}

// "src/main.rs:3:5" -> file, line, column (from the right, so "C:\x\main.rs:3:5" works).
bool parseLocation(std::string_view location, Diagnostic& diagnostic)
{
    const size_t lastColon = location.rfind(':');
    if(lastColon == std::string_view::npos)
        return false;
    const std::string_view rest = location.substr(0, lastColon);
    const size_t previousColon = rest.rfind(':');
    if(previousColon == std::string_view::npos)
        return false;
    if(!parseUnsigned(rest.substr(previousColon + 1), diagnostic.line) || !parseUnsigned(location.substr(lastColon + 1), diagnostic.column))
        return false;
    diagnostic.file = std::string(rest.substr(0, previousColon));
    return true;
}

// Cargo's closing lines are summaries, not problems in the code.
constexpr bool isCargoSummary(std::string_view message) noexcept
{
    return message.starts_with("could not compile") || message.starts_with("aborting due to") || message.starts_with("build failed")
        || (message.starts_with('`') && message.find(" generated ") != std::string_view::npos);
}

std::string relativeToRoot(std::string uri, std::string_view root)
{
    if(uri.starts_with("file://"))
    {
        uri.erase(0, 7);
        // file:///C:/x on Windows
        if(uri.size() > 3 && uri[0] == '/' && uri[2] == ':')
            uri.erase(0, 1);
    }
    if(!root.empty())
    {
        std::string prefix(root);
        std::ranges::replace(prefix, '\\', '/');
        std::string normalised = uri;
        std::ranges::replace(normalised, '\\', '/');
        if(!prefix.ends_with('/'))
            prefix += '/';
        if(normalised.starts_with(prefix))
            return normalised.substr(prefix.size());
    }
    return uri;
}

json invalid(std::string message)
{
    return {{"kind", "invalid"}, {"message", std::move(message)}};
}

} // namespace

BuildReport parseRustcOutput(std::string_view log)
{
    BuildReport report;
    std::optional<Diagnostic> pending;

    const auto flush = [&report, &pending]
    {
        if(!pending)
            return;
        // Keep located diagnostics; drop cargo's unlocated summary lines.
        if(!pending->file.empty() || !isCargoSummary(pending->message))
        {
            report.errors += pending->level == DiagnosticLevel::Error;
            report.warnings += pending->level == DiagnosticLevel::Warning;
            report.diagnostics.push_back(std::move(*pending));
        }
        pending.reset();
    };

    forEachLine(log, [&](std::string_view line)
    {
        const std::string_view trimmed = trimStart(line);
        if(trimmed.starts_with("--> ") && pending && pending->file.empty())
        {
            parseLocation(trimmed.substr(4), *pending);
            return;
        }

        DiagnosticLevel level = DiagnosticLevel::Error;
        std::string_view rest;
        if(line.starts_with("error"))
        {
            level = DiagnosticLevel::Error;
            rest = line.substr(5);
        }
        else if(line.starts_with("warning"))
        {
            level = DiagnosticLevel::Warning;
            rest = line.substr(7);
        }
        else
            return;

        // Optional code in brackets: error[E0308]: ...  warning[unused]: ...
        std::string flag;
        if(rest.starts_with('['))
        {
            const size_t close = rest.find(']');
            if(close == std::string_view::npos)
                return;
            flag = std::string(rest.substr(1, close - 1));
            rest = rest.substr(close + 1);
        }
        if(!rest.starts_with(": "))
            return;

        flush();
        Diagnostic diagnostic;
        diagnostic.level = level;
        diagnostic.flag = std::move(flag);
        diagnostic.message = std::string(rest.substr(2));
        pending = std::move(diagnostic);
    });
    flush();
    return report;
}

std::optional<JunitReport> parseJunitXml(std::string_view xml)
{
    pugi::xml_document document;
    if(!document.load_buffer(xml.data(), xml.size()))
        return std::nullopt;

    const pugi::xml_node root = document.document_element();
    const std::string_view rootName = root.name();
    if(rootName != "testsuites" && rootName != "testsuite")
        return std::nullopt;

    JunitReport report;
    for(const pugi::xpath_node& node : root.select_nodes("descendant-or-self::testcase"))
    {
        const pugi::xml_node testcase = node.node();
        ++report.total;
        if(testcase.child("skipped"))
        {
            ++report.skipped;
            continue;
        }
        if(testcase.child("failure") || testcase.child("error"))
        {
            ++report.failed;
            const std::string className = testcase.attribute("classname").as_string();
            const std::string name = testcase.attribute("name").as_string();
            report.failedTests.push_back(className.empty() ? name : className + "." + name);
        }
    }
    return report;
}

std::optional<BuildReport> parseSarif(std::string_view sarif, std::string_view root)
{
    const json document = json::parse(sarif, nullptr, false);
    if(document.is_discarded() || !document.is_object() || !document.contains("runs") || !document["runs"].is_array())
        return std::nullopt;

    BuildReport report;
    try
    {
        for(const json& run : document["runs"])
        {
            for(const json& result : run.value("results", json::array()))
            {
                Diagnostic diagnostic;
                const std::string level = result.value("level", "warning");
                diagnostic.level = level == "error" ? DiagnosticLevel::Error : level == "note" || level == "none" ? DiagnosticLevel::Note : DiagnosticLevel::Warning;
                diagnostic.flag = result.value("ruleId", "");
                if(result.contains("message"))
                    diagnostic.message = result["message"].value("text", "");

                if(result.contains("locations") && result["locations"].is_array() && !result["locations"].empty())
                {
                    const json& physical = result["locations"][0].value("physicalLocation", json::object());
                    diagnostic.file = relativeToRoot(physical.value("artifactLocation", json::object()).value("uri", ""), root);
                    const json& region = physical.value("region", json::object());
                    diagnostic.line = region.value("startLine", 0u);
                    diagnostic.column = region.value("startColumn", 0u);
                }
                report.errors += diagnostic.level == DiagnosticLevel::Error;
                report.warnings += diagnostic.level == DiagnosticLevel::Warning;
                report.diagnostics.push_back(std::move(diagnostic));
            }
        }
    }
    catch(const json::exception&)
    {
        return std::nullopt;
    }
    return report;
}

json toJson(const BuildReport& report, size_t maximumDiagnostics)
{
    json diagnostics = json::array();
    for(size_t index = 0; index < report.diagnostics.size() && index < maximumDiagnostics; ++index)
    {
        const Diagnostic& diagnostic = report.diagnostics[index];
        diagnostics.push_back({
            {"file", diagnostic.file},
            {"line", diagnostic.line},
            {"column", diagnostic.column},
            {"level", diagnostic.level == DiagnosticLevel::Error ? "error" : diagnostic.level == DiagnosticLevel::Warning ? "warning" : "note"},
            {"message", diagnostic.message},
            {"flag", diagnostic.flag},
        });
    }
    return {{"kind", "diagnostics"}, {"errors", report.errors}, {"warnings", report.warnings}, {"diagnostics", std::move(diagnostics)}};
}

json parseReport(std::string_view format, std::string_view text, std::string_view root)
{
    if(format == "gcc" || format == "msvc")
        return toJson(parseCompilerOutput(text));
    if(format == "rustc")
        return toJson(parseRustcOutput(text));
    if(format == "sarif")
    {
        const std::optional<BuildReport> report = parseSarif(text, root);
        return report ? toJson(*report) : invalid("The output is not a SARIF report");
    }
    if(format == "junit")
    {
        const std::optional<JunitReport> report = parseJunitXml(text);
        if(!report)
            return invalid("The test report is not JUnit XML");
        return {
            {"kind", "tests"},
            {"total", report->total},
            {"failed", report->failed},
            {"skipped", report->skipped},
            {"passed", report->total - report->failed - report->skipped},
            {"failed_tests", report->failedTests},
        };
    }
    if(format == "ctest")
    {
        const TestReport report = parseCtestOutput(text);
        if(!report.found)
            return invalid("No ctest summary in the output");
        return {
            {"kind", "tests"},
            {"total", report.total},
            {"failed", report.failed},
            {"skipped", 0},
            {"passed", report.passed},
            {"failed_tests", report.failedTests},
        };
    }
    if(format == "sanitizers")
    {
        const SanitizerReport report = parseSanitizerOutput(text);
        return {{"kind", "sanitizers"}, {"reports", report.reportCount}, {"first_kind", report.firstKind}, {"first_summary", report.firstSummary}};
    }
    return invalid("Unknown report format: " + std::string(format));
}

} // namespace agentcore
