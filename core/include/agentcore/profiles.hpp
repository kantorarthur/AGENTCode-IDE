#pragma once

// Language profiles: JSON files that describe how to recognise, scan and verify a project
// in one language. See docs/profiles.md and core/profiles/profile.schema.json.

#include <nlohmann/json.hpp>

#include <array>
#include <cstdint>
#include <filesystem>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

enum class Platform : uint8_t
{
    Windows,
    MacOs,
    Linux
};

constexpr Platform currentPlatform() noexcept
{
#if defined(_WIN32)
    return Platform::Windows;
#elif defined(__APPLE__)
    return Platform::MacOs;
#else
    return Platform::Linux;
#endif
}

constexpr std::string_view toString(Platform platform) noexcept
{
    switch(platform)
    {
    case Platform::Windows:
        return "windows";
    case Platform::MacOs:
        return "macos";
    case Platform::Linux:
        break;
    }
    return "linux";
}

struct VersionRule
{
    std::string file;
    std::string pattern;
    std::string label;
};

struct Variant
{
    std::vector<std::string> when;
    std::string name;
    nlohmann::json steps = nlohmann::json::array();
    std::optional<std::vector<std::string>> agentCommands;
};

struct Profile
{
    std::string id;
    std::string name;
    std::string source; // "builtin" or the user file it came from
    std::vector<std::string> markers;
    std::vector<std::string> extensions;
    std::vector<std::string> fileNames;
    std::vector<std::string> ignoreDirs;
    std::string monacoLanguage;
    std::vector<VersionRule> versionRules;
    nlohmann::json steps = nlohmann::json::array();
    std::vector<std::string> agentCommands;
    std::vector<Variant> variants;
    nlohmann::json run = nullptr; // validated "run" section, or null (see docs/profiles.md)
    nlohmann::json lsp = nullptr; // validated "lsp" section, or null
};

// A step ready to run: platform variants chosen, defaults filled in, project overrides applied.
struct ResolvedStep
{
    std::string profileId;
    std::string id;
    std::string name;
    std::string caption;
    std::vector<std::vector<std::string>> pre;
    std::vector<std::string> run;
    std::string format;
    std::string report = "stdout";
    std::vector<std::string> needs;
    std::vector<std::string> tools;
    std::vector<std::string> filesExtensions;
    bool optional = false;
    int timeoutSeconds = 600;
    std::map<std::string, std::string> env;
    std::string directory; // relative to the project root; "" is the root itself
};

struct DetectedLanguage
{
    std::string id;
    std::string name;
    std::string directory;
    std::string variant;
    std::string versionLabel;
    std::string monacoLanguage;
    std::vector<ResolvedStep> steps;
    nlohmann::json run = nullptr; // the project run rule for this platform, or null
    bool fromFilesOnly = false;   // recognised by its source files: the project has no build file
    nlohmann::json lsp = nullptr; // the language server for this platform, or null
};

struct ProjectConfigInfo
{
    bool present = false;
    std::string error;
    std::vector<std::string> commands; // every command the project itself defines, for the trust prompt
};

struct Detection
{
    std::vector<DetectedLanguage> languages;
    std::vector<ResolvedStep> extraSteps;
    std::vector<std::string> agentCommands;
    std::vector<std::string> scanExtensions;
    std::vector<std::string> scanFileNames;
    std::vector<std::string> scanIgnoreDirs;
    std::map<std::string, std::string> monacoByExtension;
    nlohmann::json runFiles = nlohmann::json::array(); // file run rules of every profile, for the file in the editor
    nlohmann::json lspByLanguage = nlohmann::json::object(); // editor language -> language server of any profile
    ProjectConfigInfo config;
    std::vector<std::string> profileErrors;
};

inline constexpr std::array<std::string_view, 9> stepFormats{
    "exit-code", "gcc", "msvc", "rustc", "junit", "sarif", "ctest", "sanitizers", "google-benchmark"};

constexpr bool isStepFormat(std::string_view format) noexcept
{
    for(const std::string_view known : stepFormats)
    {
        if(known == format)
            return true;
    }
    return false;
}

// Checks a profile against the rules of profile.schema.json that matter at run time,
// plus the ones the schema cannot express (step order, {report} usage, valid regexes).
std::optional<Profile> parseProfile(const nlohmann::json& json, std::string_view source, std::string& error);

class ProfileRegistry
{
public:
    // Built-in profiles, then *.json from userDirectory (same id replaces, new id adds).
    // Invalid user profiles are skipped and reported in errors().
    static ProfileRegistry load(const std::optional<std::filesystem::path>& userDirectory);

    [[nodiscard]] const std::vector<Profile>& profiles() const noexcept { return all; }
    [[nodiscard]] const std::vector<std::string>& errors() const noexcept { return problems; }
    [[nodiscard]] const Profile* find(std::string_view id) const noexcept;

    void add(Profile profile);

private:
    std::vector<Profile> all;
    std::vector<std::string> problems;
};

// The text of a built-in profile as shipped, for the IDE's "Edit" to start from. nullopt for an unknown id.
std::optional<std::string_view> builtinProfileText(std::string_view id);

// Checks a profile file's text the way loading does. Empty error = valid.
bool checkProfileText(std::string_view text, std::string_view fileName, std::string& error);

// configRoot is where .agentic_ide/config.json is read from. It is the user's project,
// never an agent's worktree, so an agent cannot add commands that verification would run.
// nullopt ignores the project config (the user chose not to trust its commands).
Detection detectProject(const std::filesystem::path& root, const ProfileRegistry& registry, const std::optional<std::filesystem::path>& configRoot,
    Platform platform = currentPlatform());

// Checks a "run" section (the profile's, or a project's override). Empty error = valid.
bool validateRun(const nlohmann::json& run, std::string_view where, std::string& error);

// Checks an "lsp" section. Empty error = valid.
bool validateLsp(const nlohmann::json& lsp, std::string_view where, std::string& error);

// A language server for one platform: command_windows chosen, defaults filled in.
nlohmann::json resolveLsp(const nlohmann::json& lsp, Platform platform);

// A run rule for one platform: *_windows variants chosen, defaults filled in.
nlohmann::json resolveRunRule(const nlohmann::json& rule, Platform platform);

nlohmann::json toJson(const ResolvedStep& step);
nlohmann::json toJson(const Detection& detection);

// "C++23" -> "23"; empty when the project has no C++ profile or no version. Used by the C++ skills.
std::string cxxStandardOf(const Detection& detection);

} // namespace agentcore
