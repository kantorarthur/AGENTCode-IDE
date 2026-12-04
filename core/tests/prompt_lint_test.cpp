#include "agentcore/prompt_lint.hpp"

#include <gtest/gtest.h>

namespace agentcore
{
namespace
{

bool hasRule(const std::vector<LintIssue>& issues, std::string_view rule)
{
    return std::ranges::any_of(issues, [rule](const LintIssue& issue) { return issue.ruleId == rule; });
}

const LintIssue* findRule(const std::vector<LintIssue>& issues, std::string_view rule)
{
    const auto found = std::ranges::find(issues, rule, &LintIssue::ruleId);
    return found == issues.end() ? nullptr : &*found;
}

TEST(PromptLint, ClassifiesTasks)
{
    EXPECT_EQ(classifyTask("Make the order book faster"), TaskKind::Optimize);
    EXPECT_EQ(classifyTask("Fix the crash in cancelOrder"), TaskKind::BugFix);
    EXPECT_EQ(classifyTask("Refactor the parser"), TaskKind::Refactor);
    EXPECT_EQ(classifyTask("Add unit tests for the queue"), TaskKind::Tests);
    EXPECT_EQ(classifyTask("Add a CSV exporter"), TaskKind::General);
}

TEST(PromptLint, VaguePromptGetsSuggestions)
{
    LintContext context;
    context.cxxStandard = "23";
    context.knownFiles = {"src/order_book.cpp", "src/order_book.hpp", "README.md"};

    const std::vector<LintIssue> issues = lintPrompt("Make the order book faster.", context);
    EXPECT_TRUE(hasRule(issues, "too-short"));
    EXPECT_TRUE(hasRule(issues, "optimize-without-metric"));
    EXPECT_FALSE(hasRule(issues, "no-acceptance")); // the metric rule already covers it
    ASSERT_NE(findRule(issues, "no-target"), nullptr);
    EXPECT_EQ(findRule(issues, "no-target")->suggestion, "Target: src/order_book.cpp.");
    ASSERT_NE(findRule(issues, "no-version"), nullptr);
    EXPECT_EQ(findRule(issues, "no-version")->suggestion, "Use C++23 and keep the public API unchanged.");
}

TEST(PromptLint, PrecisePromptIsClean)
{
    LintContext context;
    context.cxxStandard = "23";
    const std::vector<LintIssue> issues = lintPrompt(
        "In src/order_book.cpp make OrderBook::addOrder faster with C++23. Done when bench_order_book improves by 10% and all tests pass.", context);
    EXPECT_TRUE(issues.empty()) << issues.front().ruleId;
}

} // namespace
} // namespace agentcore
