#pragma once

// Readers for the report formats that language tools write. A handful of formats cover almost
// every tool, so supporting a new language rarely needs new code here (see docs/profiles.md).

#include "agentcore/diagnostics.hpp"

#include <nlohmann/json.hpp>

#include <optional>
#include <string>
#include <string_view>

namespace agentcore
{

// rustc, cargo and clippy: "error[E0308]: text" followed by " --> file:line:col".
BuildReport parseRustcOutput(std::string_view log);

struct JunitReport
{
    uint32_t total = 0;
    uint32_t failed = 0;  // failures and errors
    uint32_t skipped = 0;
    std::vector<std::string> failedTests;
};

// JUnit XML from pytest, Jest, Maven, Gradle, ctest and others. Testcases are counted directly;
// the totals some tools write on <testsuite> are not trusted. nullopt when the XML is invalid.
std::optional<JunitReport> parseJunitXml(std::string_view xml);

// SARIF 2.1 from Ruff, ESLint, Semgrep and others. File URIs are made relative to root when possible.
std::optional<BuildReport> parseSarif(std::string_view sarif, std::string_view root = {});

// One entry point for every step format of a profile:
//   {"kind": "diagnostics", "errors", "warnings", "diagnostics": [...]}
//   {"kind": "tests", "passed", "failed", "skipped", "total", "failed_tests": [...]}
//   {"kind": "sanitizers", "reports", "first_kind", "first_summary"}
//   {"kind": "invalid", "message"} when the text cannot be read in that format.
nlohmann::json parseReport(std::string_view format, std::string_view text, std::string_view root = {});

nlohmann::json toJson(const BuildReport& report, size_t maximumDiagnostics = 500);

} // namespace agentcore
