#include "agentcore/project_scan.hpp"

#include <gtest/gtest.h>

#include <algorithm>
#include <fstream>

namespace agentcore
{
namespace
{

namespace fs = std::filesystem;

class ProjectScanTest : public ::testing::Test
{
protected:
    void SetUp() override
    {
        root = fs::temp_directory_path() / ("agentcore_scan_" + std::to_string(::testing::UnitTest::GetInstance()->random_seed()));
        fs::remove_all(root);
        fs::create_directories(root / "src");
        fs::create_directories(root / "build");
        fs::create_directories(root / ".git");
    }

    void TearDown() override
    {
        fs::remove_all(root);
    }

    void write(const fs::path& relative, std::string_view content)
    {
        std::ofstream stream(root / relative, std::ios::binary);
        stream << content;
    }

    fs::path root;
};

TEST(CmakeParsing, ReadsProjectAndStandard)
{
    const ToolchainInfo info = parseCmakeLists("cmake_minimum_required(VERSION 3.25)\nproject(order_engine LANGUAGES CXX)\nset(CMAKE_CXX_STANDARD_REQUIRED ON)\nset(CMAKE_CXX_STANDARD 23)\n");
    EXPECT_EQ(info.projectName, "order_engine");
    EXPECT_EQ(info.cxxStandard, "23");
}

TEST(CmakeParsing, ReadsCompileFeature)
{
    const ToolchainInfo info = parseCmakeLists("PROJECT(app)\ntarget_compile_features(app PUBLIC cxx_std_20)\n");
    EXPECT_EQ(info.projectName, "app");
    EXPECT_EQ(info.cxxStandard, "20");
}

TEST_F(ProjectScanTest, ScansSourcesAndSkipsBuildFolders)
{
    write("CMakeLists.txt", "project(demo)\nset(CMAKE_CXX_STANDARD 23)\n");
    write("src/main.cpp", "int main()\n{\n    return 0;\n}\n");
    write("src/logo.png", "not text");
    write("build/generated.cpp", "int generated;");
    write(".git/config.txt", "ignored");
    write("compile_commands.json", "[]");

    for(int index = 0; index < 40; ++index)
        write("src/file" + std::to_string(index) + ".hpp", "#pragma once\nint value = 1;\n");

    const ProjectScan scan = scanProject(root, {.threadCount = 4});
    ASSERT_EQ(scan.files.size(), 44u); // CMakeLists.txt, compile_commands.json, main.cpp, logo.png, 40 headers
    EXPECT_EQ(scan.files.front().relativePath, "CMakeLists.txt");
    const auto counted = std::ranges::count_if(scan.files, [](const ProjectFile& file) { return file.counted; });
    EXPECT_EQ(counted, 42); // the logo and compile_commands.json are listed, but not read
    const auto logo = std::ranges::find(scan.files, "src/logo.png", &ProjectFile::relativePath);
    ASSERT_NE(logo, scan.files.end());
    EXPECT_FALSE(logo->counted);
    EXPECT_EQ(logo->estimatedTokens, 0u);
    EXPECT_EQ(scan.toolchain.projectName, "demo");
    EXPECT_EQ(scan.toolchain.cxxStandard, "23");
    EXPECT_TRUE(scan.toolchain.hasCompileCommands);
    EXPECT_GT(scan.estimatedTokens, 0u);

    const ProjectScan singleThreaded = scanProject(root, {.threadCount = 1});
    EXPECT_EQ(singleThreaded.total, scan.total);
}

TEST_F(ProjectScanTest, UsesExtensionsFromProfiles)
{
    write("src/app.py", "print('hello')\n");
    write("src/main.cpp", "int main() {}\n");
    write("pyproject.toml", "[project]\nname = \"app\"\n");
    write("README.md", "# app\n");
    fs::create_directories(root / "venv");
    write("venv/site.py", "x = 1\n");

    ScanOptions options;
    options.extensions = {".py", ".pyi"};
    options.fileNames = {"pyproject.toml"};
    options.ignoreDirs = {"venv"};
    const ProjectScan scan = scanProject(root, options);

    std::vector<std::string> listed;
    std::vector<std::string> counted;
    for(const ProjectFile& file : scan.files)
    {
        listed.push_back(file.relativePath);
        if(file.counted)
            counted.push_back(file.relativePath);
    }
    EXPECT_EQ(listed, (std::vector<std::string>{"README.md", "pyproject.toml", "src/app.py", "src/main.cpp"}));
    EXPECT_EQ(counted, (std::vector<std::string>{"README.md", "pyproject.toml", "src/app.py"}));
}

} // namespace
} // namespace agentcore
