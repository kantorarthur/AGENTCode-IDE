#include "agentcore/reports.hpp"

#include <gtest/gtest.h>

namespace agentcore
{
namespace
{

TEST(RustcOutput, ParsesErrorsAndWarningsWithLocations)
{
    const BuildReport report = parseRustcOutput(
        "   Compiling demo v0.1.0 (/work/demo)\n"
        "warning: unused variable: `count`\n"
        " --> src/lib.rs:4:9\n"
        "  |\n"
        "4 |     let count = 3;\n"
        "error[E0308]: mismatched types\n"
        "  --> src/main.rs:12:18\n"
        "   |\n"
        "error: aborting due to 1 previous error\n"
        "warning: `demo` (bin \"demo\") generated 1 warning\n"
        "error: could not compile `demo` (bin \"demo\") due to 1 previous error\n");

    EXPECT_EQ(report.errors, 1u);
    EXPECT_EQ(report.warnings, 1u);
    ASSERT_EQ(report.diagnostics.size(), 2u);
    EXPECT_EQ(report.diagnostics[0].file, "src/lib.rs");
    EXPECT_EQ(report.diagnostics[0].line, 4u);
    EXPECT_EQ(report.diagnostics[1].flag, "E0308");
    EXPECT_EQ(report.diagnostics[1].message, "mismatched types");
    EXPECT_EQ(report.diagnostics[1].column, 18u);
}

TEST(RustcOutput, KeepsWindowsPaths)
{
    const BuildReport report = parseRustcOutput("error: expected `;`\n --> C:\\work\\demo\\src\\main.rs:2:5\n");
    ASSERT_EQ(report.diagnostics.size(), 1u);
    EXPECT_EQ(report.diagnostics[0].file, "C:\\work\\demo\\src\\main.rs");
    EXPECT_EQ(report.diagnostics[0].line, 2u);
}

TEST(CompilerOutput, ParsesGoAndGoVet)
{
    const BuildReport build = parseCompilerOutput("# example.com/app\n./main.go:7:2: declared and not used: x\n");
    EXPECT_EQ(build.errors, 1u);
    ASSERT_EQ(build.diagnostics.size(), 1u);
    EXPECT_EQ(build.diagnostics[0].file, "./main.go");
    EXPECT_EQ(build.diagnostics[0].line, 7u);

    const BuildReport vet = parseCompilerOutput("# example.com/app\nvet: ./main.go:9:13: fmt.Printf format %d has arg s of wrong type string\n");
    EXPECT_EQ(vet.errors, 1u);
}

TEST(CompilerOutput, ParsesMavenAndJavac)
{
    const BuildReport maven = parseCompilerOutput(
        "[INFO] Compiling 3 source files with javac [debug target 17] to target\\classes\n"
        "[ERROR] /C:/Users/Kanto/shop/src/main/java/Main.java:[13,47] package com.formdev.flatlaf.intellijthemes does not exist\n"
        "[WARNING] /home/a/shop/src/main/java/Cart.java:[5,9] unchecked conversion\n"
        "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.13.0:compile (default-compile)\n");
    EXPECT_EQ(maven.errors, 1u);
    EXPECT_EQ(maven.warnings, 1u);
    ASSERT_EQ(maven.diagnostics.size(), 2u);
    EXPECT_EQ(maven.diagnostics[0].file, "C:/Users/Kanto/shop/src/main/java/Main.java");
    EXPECT_EQ(maven.diagnostics[0].line, 13u);
    EXPECT_EQ(maven.diagnostics[0].column, 47u);
    EXPECT_EQ(maven.diagnostics[0].message, "package com.formdev.flatlaf.intellijthemes does not exist");

    const BuildReport javac = parseCompilerOutput("C:\\Users\\Kanto\\shop\\Main.java:13: error: package com.formdev does not exist\n");
    EXPECT_EQ(javac.errors, 1u);
    ASSERT_EQ(javac.diagnostics.size(), 1u);
    EXPECT_EQ(javac.diagnostics[0].line, 13u);
}

TEST(CompilerOutput, IgnoresTextThatOnlyLooksLikeALocation)
{
    const BuildReport report = parseCompilerOutput("Started at 12:30:15: building\nok  \texample.com/app\t0.01s\n");
    EXPECT_TRUE(report.diagnostics.empty());
}

TEST(CompilerOutput, ReadsTypeScriptInMsvcFormat)
{
    const BuildReport report = parseCompilerOutput("src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n");
    EXPECT_EQ(report.errors, 1u);
    ASSERT_EQ(report.diagnostics.size(), 1u);
    EXPECT_EQ(report.diagnostics[0].file, "src/app.ts");
    EXPECT_EQ(report.diagnostics[0].line, 3u);
}

TEST(JunitXml, CountsTestcasesNotSuiteTotals)
{
    const std::optional<JunitReport> report = parseJunitXml(R"(<?xml version="1.0"?>
<testsuites>
  <testsuite name="pytest" tests="99" failures="0">
    <testcase classname="tests.test_math" name="test_add"/>
    <testcase classname="tests.test_math" name="test_div"><failure message="ZeroDivisionError"/></testcase>
    <testcase classname="tests.test_math" name="test_slow"><skipped/></testcase>
    <testcase name="test_io"><error message="boom"/></testcase>
  </testsuite>
</testsuites>)");
    ASSERT_TRUE(report.has_value());
    EXPECT_EQ(report->total, 4u);
    EXPECT_EQ(report->failed, 2u);
    EXPECT_EQ(report->skipped, 1u);
    ASSERT_EQ(report->failedTests.size(), 2u);
    EXPECT_EQ(report->failedTests[0], "tests.test_math.test_div");
    EXPECT_EQ(report->failedTests[1], "test_io");
}

TEST(JunitXml, RejectsOtherXml)
{
    EXPECT_FALSE(parseJunitXml("<html><body/></html>").has_value());
    EXPECT_FALSE(parseJunitXml("not xml at all <").has_value());
}

TEST(Sarif, ReadsResultsWithRelativePaths)
{
    const std::optional<BuildReport> report = parseSarif(R"({
        "version": "2.1.0",
        "runs": [{"results": [
            {"ruleId": "F401", "level": "error", "message": {"text": "os imported but unused"},
             "locations": [{"physicalLocation": {"artifactLocation": {"uri": "file:///work/app/src/main.py"}, "region": {"startLine": 1, "startColumn": 8}}}]},
            {"ruleId": "E501", "message": {"text": "line too long"}}
        ]}]
    })", "/work/app");
    ASSERT_TRUE(report.has_value());
    EXPECT_EQ(report->errors, 1u);
    EXPECT_EQ(report->warnings, 1u);
    EXPECT_EQ(report->diagnostics[0].file, "src/main.py");
    EXPECT_EQ(report->diagnostics[0].line, 1u);
    EXPECT_EQ(report->diagnostics[0].flag, "F401");
}

TEST(Sarif, RejectsWrongShapes)
{
    EXPECT_FALSE(parseSarif("[]").has_value());
    EXPECT_FALSE(parseSarif(R"({"runs": [{"results": [{"message": 5}]}]})").has_value());
}

TEST(ParseReport, DispatchesByFormat)
{
    const nlohmann::json tests = parseReport("junit", R"(<testsuite><testcase name="a"/><testcase name="b"/></testsuite>)");
    EXPECT_EQ(tests["kind"], "tests");
    EXPECT_EQ(tests["passed"], 2);

    const nlohmann::json build = parseReport("rustc", "error: oops\n --> src/main.rs:1:1\n");
    EXPECT_EQ(build["kind"], "diagnostics");
    EXPECT_EQ(build["errors"], 1);

    EXPECT_EQ(parseReport("junit", "garbage")["kind"], "invalid");
    EXPECT_EQ(parseReport("yaml", "")["kind"], "invalid");
}

} // namespace
} // namespace agentcore
