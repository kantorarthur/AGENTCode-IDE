#include "agentcore/diagnostics.hpp"

#include <gtest/gtest.h>

namespace agentcore
{
namespace
{

TEST(CompilerOutput, ParsesGccAndClang)
{
    constexpr std::string_view log =
        "[ 50%] Building CXX object src/CMakeFiles/app.dir/main.cpp.o\n"
        "/home/me/app/src/main.cpp:12:9: warning: unused variable 'count' [-Wunused-variable]\n"
        "/home/me/app/src/main.cpp:20:5: error: 'foo' was not declared in this scope\n"
        "/home/me/app/src/main.cpp:3:1: note: declared here\r\n"
        "collect2: error: ld returned 1 exit status\n";

    const BuildReport report = parseCompilerOutput(log);
    ASSERT_EQ(report.diagnostics.size(), 4u);
    EXPECT_EQ(report.errors, 2u);
    EXPECT_EQ(report.warnings, 1u);

    const Diagnostic& warning = report.diagnostics[0];
    EXPECT_EQ(warning.file, "/home/me/app/src/main.cpp");
    EXPECT_EQ(warning.line, 12u);
    EXPECT_EQ(warning.column, 9u);
    EXPECT_EQ(warning.flag, "-Wunused-variable");
    EXPECT_EQ(warning.message, "unused variable 'count'");
    EXPECT_EQ(report.diagnostics[2].message, "declared here");
    EXPECT_EQ(report.diagnostics[3].file, "collect2");
}

TEST(CompilerOutput, KeepsWindowsDriveLetters)
{
    const BuildReport report = parseCompilerOutput("C:\\work\\app\\main.cpp:7:3: warning: comparison of integers of different signs [-Wsign-compare]\n");
    ASSERT_EQ(report.diagnostics.size(), 1u);
    EXPECT_EQ(report.diagnostics[0].file, "C:\\work\\app\\main.cpp");
    EXPECT_EQ(report.diagnostics[0].line, 7u);
}

TEST(CompilerOutput, ParsesMsvc)
{
    const BuildReport report = parseCompilerOutput(
        "C:\\app\\main.cpp(14,22): error C2065: 'counter': undeclared identifier\n"
        "C:\\app\\util.cpp(3): warning C4996: 'strcpy': This function may be unsafe.\n");
    ASSERT_EQ(report.diagnostics.size(), 2u);
    EXPECT_EQ(report.diagnostics[0].file, "C:\\app\\main.cpp");
    EXPECT_EQ(report.diagnostics[0].line, 14u);
    EXPECT_EQ(report.diagnostics[0].column, 22u);
    EXPECT_EQ(report.diagnostics[0].flag, "C2065");
    EXPECT_EQ(report.diagnostics[1].level, DiagnosticLevel::Warning);
    EXPECT_EQ(report.diagnostics[1].line, 3u);
}

TEST(SanitizerOutput, FindsAddressSanitizerReport)
{
    const SanitizerReport report = parseSanitizerOutput(
        "==4242==ERROR: AddressSanitizer: heap-use-after-free on address 0x602000000010\n"
        "    #0 0x4c3 in OrderBook::cancelOrder src/order_book.cpp:55\n"
        "SUMMARY: AddressSanitizer: heap-use-after-free src/order_book.cpp:55 in OrderBook::cancelOrder\n");
    EXPECT_EQ(report.reportCount, 1u);
    EXPECT_EQ(report.firstKind, "heap-use-after-free");
    EXPECT_TRUE(report.firstSummary.starts_with("SUMMARY: AddressSanitizer"));
}

TEST(SanitizerOutput, FindsUndefinedBehavior)
{
    const SanitizerReport report = parseSanitizerOutput("src/math.cpp:9:14: runtime error: signed integer overflow: 2147483647 + 1 cannot be represented in type 'int'\n");
    EXPECT_EQ(report.reportCount, 1u);
    EXPECT_EQ(report.firstKind, "signed integer overflow");
}

TEST(SanitizerOutput, CleanLogHasNoReports)
{
    EXPECT_EQ(parseSanitizerOutput("All tests passed\n").reportCount, 0u);
}

TEST(CtestOutput, ParsesSummaryAndFailures)
{
    const TestReport report = parseCtestOutput(
        "96% tests passed, 2 tests failed out of 48\n"
        "\n"
        "Total Test time (real) =   1.20 sec\n"
        "\n"
        "The following tests FAILED:\n"
        "\t 17 - OrderBook.CancelTwice (Failed)\n"
        "\t 18 - OrderBook.CancelMissing (Subprocess aborted)\n"
        "Errors while running CTest\n");
    EXPECT_TRUE(report.found);
    EXPECT_EQ(report.failed, 2u);
    EXPECT_EQ(report.total, 48u);
    EXPECT_EQ(report.passed, 46u);
    ASSERT_EQ(report.failedTests.size(), 2u);
    EXPECT_EQ(report.failedTests[0], "OrderBook.CancelTwice");
    EXPECT_EQ(report.failedTests[1], "OrderBook.CancelMissing");
}

} // namespace
} // namespace agentcore
