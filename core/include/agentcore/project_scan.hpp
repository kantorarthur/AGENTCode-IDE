#pragma once

#include "agentcore/text_scan.hpp"

#include <array>
#include <cstdint>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

// Paths in requests and answers are UTF-8. On Windows std::filesystem converts them with the system's
// old code page instead, where a folder named "ședințe" is an error or another name: call this once
// at the start, before any path is used. Elsewhere it does nothing.
void useUtf8Paths();

struct ProjectFile
{
    std::string relativePath;
    uint64_t bytes = 0;
    uint64_t estimatedTokens = 0;
    // True for source files of the detected languages: only these are read and count toward
    // the token estimate. Every other file is still listed, so the explorer shows the whole project.
    bool counted = false;
};

struct ToolchainInfo
{
    std::string projectName;
    std::string cxxStandard; // "23" when the project asks for C++23, empty when unknown
    bool usesCmake = false;
    bool hasCompileCommands = false;
    bool hasClangFormat = false;
    bool hasClaudeMd = false;
};

struct ProjectScan
{
    std::vector<ProjectFile> files;
    TextStats total;
    uint64_t estimatedTokens = 0;
    uint32_t skippedFiles = 0; // source files too large to count, plus files past maxListedFiles
    ToolchainInfo toolchain;
};

struct ScanOptions
{
    size_t threadCount = 0;                     // 0 = hardware concurrency
    uint64_t maxFileBytes = uint64_t{2} << 20;  // larger files are listed but not counted (generated or vendored)
    size_t maxListedFiles = 20000;              // protects the UI from huge folders that no profile ignores

    // From the detected language profiles. Empty extensions means the built-in C/C++ defaults.
    std::vector<std::string> extensions{};
    std::vector<std::string> fileNames{};
    std::vector<std::string> ignoreDirs{};
};

// Project files every language has: documentation and configuration.
inline constexpr std::array<std::string_view, 5> commonExtensions{".md", ".json", ".toml", ".yaml", ".yml"};

inline constexpr std::array<std::string_view, 14> sourceExtensions{
    ".cpp", ".cc", ".cxx", ".c", ".h", ".hpp", ".hh", ".hxx", ".ipp", ".inl", ".tpp", ".cmake", ".md", ".txt"};

inline constexpr std::array<std::string_view, 9> ignoredDirectories{
    ".git", ".agentic_ide", "node_modules", "build", "out", ".cache", ".vs", ".idea", "third_party"};

constexpr bool hasSourceExtension(std::string_view fileName) noexcept
{
    for(const std::string_view extension : sourceExtensions)
    {
        if(fileName.ends_with(extension))
            return true;
    }
    return false;
}

constexpr bool isIgnoredDirectory(std::string_view directoryName) noexcept
{
    if(directoryName.starts_with("cmake-build-") || directoryName.starts_with("build-"))
        return true;
    for(const std::string_view ignored : ignoredDirectories)
    {
        if(directoryName == ignored)
            return true;
    }
    return false;
}

static_assert(hasSourceExtension("order_book.cpp"));
static_assert(!hasSourceExtension("logo.png"));
static_assert(isIgnoredDirectory("cmake-build-release"));

// Lists every file under root (except ignored folders) and reads the source files on a pool of
// threads to estimate their token cost.
ProjectScan scanProject(const std::filesystem::path& root, const ScanOptions& options = {});

// Extracts the project name and C++ standard from CMakeLists.txt text.
ToolchainInfo parseCmakeLists(std::string_view cmakeText);

} // namespace agentcore
