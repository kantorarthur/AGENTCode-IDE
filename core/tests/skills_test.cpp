#include "agentcore/skills.hpp"

#include <gtest/gtest.h>

#include <fstream>
#include <sstream>

namespace agentcore
{
namespace
{

namespace fs = std::filesystem;

std::string readFile(const fs::path& path)
{
    std::ifstream stream(path, std::ios::binary);
    std::ostringstream content;
    content << stream.rdbuf();
    return content.str();
}

TEST(ManagedBlock, AppendsReplacesAndRemoves)
{
    const std::string original = "# My project\n\nHand-written notes.\n";
    const std::string added = updateManagedBlock(original, "- rule one\n");
    EXPECT_TRUE(added.starts_with(original));
    EXPECT_NE(added.find("- rule one"), std::string::npos);

    const std::string replaced = updateManagedBlock(added, "- rule two\n");
    EXPECT_EQ(replaced.find("- rule one"), std::string::npos);
    EXPECT_NE(replaced.find("- rule two"), std::string::npos);
    EXPECT_TRUE(replaced.starts_with(original));

    EXPECT_EQ(updateManagedBlock(replaced, ""), original + "\n");
}

TEST(ManagedBlock, KeepsTextAfterBlock)
{
    const std::string document = std::string("before\n") + std::string(managedBlockBegin) + "\nold\n" + std::string(managedBlockEnd) + "\nafter\n";
    const std::string updated = updateManagedBlock(document, "new\n");
    EXPECT_NE(updated.find("before\n"), std::string::npos);
    EXPECT_NE(updated.find("\nafter\n"), std::string::npos);
    EXPECT_EQ(updated.find("old"), std::string::npos);
}

class ApplySkillsTest : public ::testing::Test
{
protected:
    void SetUp() override
    {
        root = fs::temp_directory_path() / "agentcore_skills_test";
        fs::remove_all(root);
        fs::create_directories(root);
        // Binary, so Windows writes the same bytes as everywhere else (no \r\n).
        std::ofstream(root / "CLAUDE.md", std::ios::binary) << "# Notes\nKeep me.\n";
    }

    void TearDown() override
    {
        fs::remove_all(root);
    }

    fs::path root;
};

TEST_F(ApplySkillsTest, WritesAndRemovesGeneratedSkills)
{
    std::string error;
    const ProjectFacts facts{"23", "GCC 14"};
    const auto first = applySkills(root, {"full-optimizations", "strict-sanitizers"}, facts, error);
    ASSERT_TRUE(first.has_value()) << error;
    EXPECT_EQ(first->writtenFiles.size(), 2u);
    EXPECT_TRUE(first->claudeMdChanged);

    const std::string claudeMd = readFile(root / "CLAUDE.md");
    EXPECT_TRUE(claudeMd.starts_with("# Notes\nKeep me.\n"));
    EXPECT_NE(claudeMd.find("C++23"), std::string::npos);
    EXPECT_TRUE(readFile(root / ".claude/skills/full-optimizations/SKILL.md").starts_with("---\nname: full-optimizations\n"));
    EXPECT_TRUE(first->agentsMdChanged);
    const std::string agentsMd = readFile(root / "AGENTS.md");
    EXPECT_NE(agentsMd.find("(.claude/skills/full-optimizations/SKILL.md)"), std::string::npos);
    EXPECT_NE(agentsMd.find("C++23"), std::string::npos);

    const auto second = applySkills(root, {"strict-sanitizers"}, facts, error);
    ASSERT_TRUE(second.has_value()) << error;
    EXPECT_EQ(second->removedFiles.size(), 1u);
    EXPECT_FALSE(fs::exists(root / ".claude/skills/full-optimizations"));
    EXPECT_EQ(installedSkills(root), std::vector<std::string>{"strict-sanitizers"});
}

TEST_F(ApplySkillsTest, NeverDeletesUserEditedSkills)
{
    std::string error;
    ASSERT_TRUE(applySkills(root, {"low-latency"}, {}, error).has_value());
    std::ofstream(root / ".claude/skills/low-latency/SKILL.md", std::ios::app) << "My own extra rule.\n";

    const auto result = applySkills(root, {}, {}, error);
    ASSERT_TRUE(result.has_value()) << error;
    EXPECT_TRUE(result->removedFiles.empty());
    EXPECT_EQ(result->keptModifiedFiles.size(), 1u);
    EXPECT_TRUE(fs::exists(root / ".claude/skills/low-latency/SKILL.md"));
}

TEST_F(ApplySkillsTest, RejectsUnknownSkill)
{
    std::string error;
    EXPECT_FALSE(applySkills(root, {"does-not-exist"}, {}, error).has_value());
    EXPECT_NE(error.find("does-not-exist"), std::string::npos);
}

} // namespace
} // namespace agentcore
