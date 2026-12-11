#include "agentcore/profiles.hpp"

#include <algorithm>
#include <cctype>
#include <fstream>
#include <regex>
#include <set>
#include <span>
#include <sstream>
#include <system_error>

namespace agentcore
{

// Generated at configure time from core/profiles/*.json (see CMakeLists.txt).
struct BuiltinProfileFile
{
    std::string_view name;
    std::string_view json;
};
std::span<const BuiltinProfileFile> builtinProfileFiles() noexcept;

namespace
{

namespace fs = std::filesystem;
using json = nlohmann::json;

constexpr uint64_t maxVersionFileBytes = uint64_t{1} << 20;

// Folders never searched for markers, whatever the profiles say.
constexpr std::array<std::string_view, 6> alwaysSkippedDirectories{".git", ".agentic_ide", "node_modules", "target", "build", ".venv"};

constexpr bool isIdentifier(std::string_view text) noexcept
{
    if(text.empty() || text.size() > 32 || text.front() < 'a' || text.front() > 'z')
        return false;
    for(const char character : text)
    {
        const bool allowed = (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character == '-';
        if(!allowed)
            return false;
    }
    return true;
}

static_assert(isIdentifier("cpp"));
static_assert(!isIdentifier("C++"));

bool isStringArray(const json& value, bool allowEmpty = true)
{
    return value.is_array() && (allowEmpty || !value.empty())
        && std::ranges::all_of(value, [](const json& item) { return item.is_string() && !item.get_ref<const std::string&>().empty(); });
}

std::vector<std::string> strings(const json& value)
{
    std::vector<std::string> result;
    if(!value.is_array())
        return result;
    for(const json& item : value)
    {
        if(item.is_string())
            result.push_back(item.get<std::string>());
    }
    return result;
}

// A file name or "*.ext"; never a path, so profiles cannot point outside the project.
bool isFileName(std::string_view name) noexcept
{
    return !name.empty() && name.find('/') == std::string_view::npos && name.find('\\') == std::string_view::npos && name != "." && name != "..";
}

bool isCommandList(const json& value)
{
    return value.is_array() && std::ranges::all_of(value, [](const json& command) { return isStringArray(command, false); });
}

bool validateRunRule(const json& rule, bool fileRule, const std::string& where, std::string& error)
{
    const auto fail = [&](const std::string& message)
    {
        error = where + ": " + message;
        return false;
    };
    if(!rule.is_object())
        return fail("a run rule must be an object");

    static const std::set<std::string, std::less<>> common{"build", "build_windows", "configure", "configure_windows", "run", "run_windows", "format", "env", "tools", "debug"};
    for(const auto& [key, value] : rule.items())
    {
        const bool known = common.contains(key) || (fileRule && (key == "extensions" || key == "scaffold" || key == "project_markers"))
            || (!fileRule && (key == "when_files" || key == "targets"));
        if(!known)
            return fail("unknown field '" + key + "'");
    }
    if(!rule.contains("run") || !isStringArray(rule["run"], false))
        return fail("'run' must be a non-empty list of strings");
    if(rule.contains("run_windows") && !isStringArray(rule["run_windows"], false))
        return fail("'run_windows' must be a non-empty list of strings");
    for(const char* key : {"build", "build_windows", "configure", "configure_windows"})
    {
        if(rule.contains(key) && !isCommandList(rule[key]))
            return fail(std::string("'") + key + "' must be a list of commands");
    }
    if(rule.contains("format"))
    {
        const json& format = rule["format"];
        const bool valid = format == "gcc" || format == "msvc" || format == "rustc" || format == "exit-code";
        if(!valid)
            return fail("'format' must be gcc, msvc, rustc or exit-code");
    }
    if(rule.contains("env") && (!rule["env"].is_object() || !std::ranges::all_of(rule["env"], [](const json& value) { return value.is_string(); })))
        return fail("'env' must map names to strings");
    if(rule.contains("tools") && !isStringArray(rule["tools"]))
        return fail("'tools' must be a list of strings");
    if(rule.contains("debug"))
    {
        const json& debug = rule["debug"];
        if(!debug.is_object())
            return fail("'debug' must be an object");
        static const std::set<std::string, std::less<>> debugKeys{"adapter", "program", "args", "cwd", "launch"};
        for(const auto& [key, value] : debug.items())
        {
            if(!debugKeys.contains(key))
                return fail("unknown field 'debug." + key + "'");
        }
        if(!debug.contains("adapter") || !isStringArray(debug["adapter"], false))
            return fail("'debug.adapter' must be a non-empty list of debugger names");
        if(!debug.contains("program") || !debug["program"].is_string() || debug["program"].get<std::string>().empty())
            return fail("'debug.program' must name the program or file to debug");
        if(debug.contains("args") && !isStringArray(debug["args"]))
            return fail("'debug.args' must be a list of strings");
        if(debug.contains("cwd") && !debug["cwd"].is_string())
            return fail("'debug.cwd' must be a string");
        if(debug.contains("launch") && !debug["launch"].is_object())
            return fail("'debug.launch' must be an object");
    }
    if(fileRule)
    {
        if(!rule.contains("extensions") || !isStringArray(rule["extensions"], false))
            return fail("'extensions' must be a non-empty list");
        for(const json& extension : rule["extensions"])
        {
            if(extension.get<std::string>().size() < 2 || extension.get<std::string>().front() != '.')
                return fail("extensions must start with a dot, like \".cpp\"");
        }
        if(rule.contains("scaffold") && rule["scaffold"] != "cmake" && rule["scaffold"] != "javac")
            return fail("'scaffold' must be cmake or javac");
        if(rule.contains("project_markers") && (!isStringArray(rule["project_markers"], false) || !std::ranges::all_of(rule["project_markers"], [](const json& name) { return isFileName(name.get<std::string>()); })))
            return fail("'project_markers' must be a list of file names");
    }
    else
    {
        if(rule.contains("when_files") && (!isStringArray(rule["when_files"]) || !std::ranges::all_of(rule["when_files"], [](const json& name) { return isFileName(name.get<std::string>()); })))
            return fail("'when_files' must be a list of file names");
        if(rule.contains("targets") && rule["targets"] != "cmake")
            return fail("'targets' can only be cmake");
    }
    return true;
}

bool validateStep(const json& step, std::string_view where, std::vector<std::string>& earlierIds, std::string& error)
{
    const auto fail = [&](const std::string& message)
    {
        error = std::string(where) + ": " + message;
        return false;
    };

    if(!step.is_object())
        return fail("every step must be an object");
    if(!step.contains("id") || !step["id"].is_string() || !isIdentifier(step["id"].get<std::string>()))
        return fail("step 'id' must be lower case letters, digits and '-'");
    const std::string id = step["id"].get<std::string>();
    if(std::ranges::find(earlierIds, id) != earlierIds.end())
        return fail("step id '" + id + "' is used twice");
    if(!step.contains("name") || !step["name"].is_string() || step["name"].get<std::string>().empty())
        return fail("step '" + id + "' needs a 'name'");
    if(!step.contains("run") || !isStringArray(step["run"], false))
        return fail("step '" + id + "': 'run' must be a non-empty list of strings");
    if(step.contains("run_windows") && !isStringArray(step["run_windows"], false))
        return fail("step '" + id + "': 'run_windows' must be a non-empty list of strings");
    for(const char* key : {"pre", "pre_windows"})
    {
        if(!step.contains(key))
            continue;
        if(!step[key].is_array() || !std::ranges::all_of(step[key], [](const json& command) { return isStringArray(command, false); }))
            return fail("step '" + id + "': '" + key + "' must be a list of commands");
    }
    if(!step.contains("format") || !step["format"].is_string() || !isStepFormat(step["format"].get<std::string>()))
        return fail("step '" + id + "': unknown 'format'");

    if(step.contains("caption") && !step["caption"].is_string())
        return fail("step '" + id + "': 'caption' must be a string");
    if(step.contains("optional") && !step["optional"].is_boolean())
        return fail("step '" + id + "': 'optional' must be true or false");
    if(step.contains("report") && !step["report"].is_string())
        return fail("step '" + id + "': 'report' must be stdout or file");
    const std::string report = step.value("report", "stdout");
    if(report != "stdout" && report != "file")
        return fail("step '" + id + "': 'report' must be stdout or file");
    if(report == "file")
    {
        const bool mentionsReport = std::ranges::any_of(step["run"], [](const json& argument) { return argument.get<std::string>().find("{report}") != std::string::npos; });
        if(!mentionsReport)
            return fail("step '" + id + "': report is 'file' but 'run' never uses {report}");
    }
    for(const char* key : {"needs", "tools", "files_extensions", "when_files", "platforms"})
    {
        if(step.contains(key) && !isStringArray(step[key]))
            return fail("step '" + id + "': '" + key + "' must be a list of strings");
    }
    for(const std::string& needed : strings(step.value("needs", json::array())))
    {
        if(std::ranges::find(earlierIds, needed) == earlierIds.end())
            return fail("step '" + id + "' needs '" + needed + "', which is not an earlier step");
    }
    if(step.contains("timeout_seconds"))
    {
        const json& timeout = step["timeout_seconds"];
        if(!timeout.is_number_integer() || timeout.get<int64_t>() < 5 || timeout.get<int64_t>() > 7200)
            return fail("step '" + id + "': 'timeout_seconds' must be between 5 and 7200");
    }
    if(step.contains("env") && (!step["env"].is_object() || !std::ranges::all_of(step["env"], [](const json& value) { return value.is_string(); })))
        return fail("step '" + id + "': 'env' must map names to strings");

    earlierIds.push_back(id);
    return true;
}

bool validateSteps(const json& steps, std::string_view where, std::string& error)
{
    if(!steps.is_array())
    {
        error = std::string(where) + ": 'steps' must be a list";
        return false;
    }
    std::vector<std::string> ids;
    return std::ranges::all_of(steps, [&](const json& step) { return validateStep(step, where, ids, error); });
}

std::optional<std::string> readSmallFile(const fs::path& path)
{
    std::error_code error;
    if(!fs::is_regular_file(path, error) || fs::file_size(path, error) > maxVersionFileBytes)
        return std::nullopt;
    std::ifstream stream(path, std::ios::binary);
    if(!stream)
        return std::nullopt;
    std::ostringstream content;
    content << stream.rdbuf();
    return std::move(content).str();
}

bool fileMatches(const fs::path& directory, std::string_view marker)
{
    std::error_code error;
    if(!marker.starts_with("*."))
        return fs::exists(directory / std::string(marker), error);

    const std::string_view extension = marker.substr(1);
    for(const fs::directory_entry& entry : fs::directory_iterator(directory, fs::directory_options::skip_permission_denied, error))
    {
        if(entry.is_regular_file(error) && entry.path().filename().string().ends_with(extension))
            return true;
    }
    return false;
}

bool anyFileMatches(const fs::path& directory, const std::vector<std::string>& names)
{
    return std::ranges::any_of(names, [&](const std::string& name) { return fileMatches(directory, name); });
}

// How a piece that starts inside the text is searched: '^' matches only at the start of the text,
// never at a piece's start, and '\b' sees the character before the piece.
std::regex_constants::match_flag_type pieceFlags([[maybe_unused]] const std::string& text, size_t start)
{
    if(start == 0)
        return std::regex_constants::match_default;
#if defined(_LIBCPP_VERSION)
    // libc++ (macOS) still lets '^' match at the start of the range with match_prev_avail, so it is
    // told directly: not the start of a line, and not the start of a word after a word character.
    const unsigned char before = static_cast<unsigned char>(text[start - 1]);
    const bool afterWord = std::isalnum(before) || before == '_';
    return afterWord ? std::regex_constants::match_not_bol | std::regex_constants::match_not_bow : std::regex_constants::match_not_bol;
#else
    // libstdc++ and MSVC look at the character before the piece. (libstdc++ applies match_not_bow
    // to every place it tries, so the libc++ way would miss a '\b' later in the piece.)
    return std::regex_constants::match_prev_avail;
#endif
}

// The first capture of the first match. std::regex goes one call deeper for every character that a
// '\s*' takes, so a file with a very long run of spaces would end the process with a stack overflow:
// the text is searched in overlapping pieces. A version rule matches a few words, far less than one.
std::optional<std::string> firstCapture(const std::string& text, const std::string& pattern)
{
    constexpr size_t pieceSize = 4096;
    constexpr size_t step = pieceSize / 2;
    try
    {
        const std::regex expression(pattern, std::regex::ECMAScript);
        for(size_t start = 0; start == 0 || start + step < text.size(); start += step)
        {
            const size_t end = std::min(text.size(), start + pieceSize);
            const auto flags = pieceFlags(text, start);
            const auto begin = text.begin();
            std::smatch match;
            if(!std::regex_search(begin + static_cast<std::ptrdiff_t>(start), begin + static_cast<std::ptrdiff_t>(end), match, expression, flags) || match.size() < 2)
                continue;
            // A match up to the end of the piece may be cut ("C++2|3"): the next piece has all of it.
            const bool cut = end < text.size() && match[0].second == begin + static_cast<std::ptrdiff_t>(end);
            if(!cut || static_cast<size_t>(match.position(size_t{0})) < step)
                return match[1].str();
        }
    }
    catch(const std::regex_error&)
    {
        // Patterns were checked when the profile was loaded; a search can still be refused as too complex.
    }
    return std::nullopt;
}

std::string readVersion(const fs::path& directory, const std::vector<VersionRule>& rules)
{
    for(const VersionRule& rule : rules)
    {
        const std::optional<std::string> text = readSmallFile(directory / rule.file);
        if(!text)
            continue;
        if(const std::optional<std::string> version = firstCapture(*text, rule.pattern))
        {
            std::string label = rule.label;
            label.replace(label.find("{1}"), 3, *version);
            return label;
        }
    }
    return {};
}

void mergeInto(std::vector<std::string>& target, const std::vector<std::string>& values)
{
    for(const std::string& value : values)
    {
        if(std::ranges::find(target, value) == target.end())
            target.push_back(value);
    }
}

std::string commandText(const std::vector<std::string>& command)
{
    std::string text;
    for(const std::string& argument : command)
    {
        if(!text.empty())
            text += ' ';
        text += argument.find(' ') == std::string::npos ? argument : "\"" + argument + "\"";
    }
    return text;
}

// Adds everything one object of config.json (a step, or a project's run rule) can make the IDE run:
// its commands for every platform, the environment they get (RUSTC_WRAPPER or LD_PRELOAD is as good
// as a command) and the debugger's settings (which can hold debugger commands). The user trusts this
// list, so a field that runs something must be in it.
void listCommands(const json& rule, const std::string& where, std::vector<std::string>& commands)
{
    if(!rule.is_object())
        return;
    for(const char* key : {"configure", "configure_windows", "build", "build_windows", "pre", "pre_windows"})
    {
        if(rule.contains(key) && rule[key].is_array())
        {
            for(const json& command : rule[key])
                commands.push_back(commandText(strings(command)));
        }
    }
    for(const char* key : {"run", "run_windows"})
    {
        if(rule.contains(key))
            commands.push_back(commandText(strings(rule[key])));
    }
    if(rule.contains("env") && rule["env"].is_object())
    {
        for(const auto& [name, value] : rule["env"].items())
            commands.push_back(commandText({"env", name + "=" + (value.is_string() ? value.get<std::string>() : value.dump())}) + " (for " + where + ")");
    }
    if(rule.contains("debug"))
        commands.push_back("debug " + rule["debug"].dump() + " (for " + where + ")");
}

// Turns a validated step object into a runnable step for this platform. Returns nullopt when the
// step does not apply here (other platform, or none of its when_files exist).
std::optional<ResolvedStep> resolveStep(const json& step, const std::string& profileId, const std::vector<std::string>& profileExtensions,
    const fs::path& directory, const std::string& relativeDirectory, Platform platform)
{
    const std::vector<std::string> platforms = strings(step.value("platforms", json::array()));
    if(!platforms.empty() && std::ranges::find(platforms, std::string(toString(platform))) == platforms.end())
        return std::nullopt;
    const std::vector<std::string> whenFiles = strings(step.value("when_files", json::array()));
    if(!whenFiles.empty() && !anyFileMatches(directory, whenFiles))
        return std::nullopt;

    const bool windows = platform == Platform::Windows;
    ResolvedStep resolved;
    resolved.profileId = profileId;
    resolved.id = step["id"].get<std::string>();
    resolved.name = step["name"].get<std::string>();
    resolved.caption = step.value("caption", "");
    resolved.run = strings(windows && step.contains("run_windows") ? step["run_windows"] : step["run"]);
    const json& pre = windows && step.contains("pre_windows") ? step["pre_windows"] : step.value("pre", json::array());
    for(const json& command : pre)
        resolved.pre.push_back(strings(command));
    resolved.format = step["format"].get<std::string>();
    resolved.report = step.value("report", "stdout");
    resolved.needs = strings(step.value("needs", json::array()));
    resolved.tools = step.contains("tools") ? strings(step["tools"]) : std::vector<std::string>{resolved.run.front()};
    resolved.filesExtensions = step.contains("files_extensions") ? strings(step["files_extensions"]) : profileExtensions;
    resolved.optional = step.value("optional", false);
    resolved.timeoutSeconds = step.value("timeout_seconds", 600);
    if(step.contains("env"))
    {
        for(const auto& [name, value] : step["env"].items())
            resolved.env[name] = value.get<std::string>();
    }
    resolved.directory = relativeDirectory;
    return resolved;
}

struct ProjectConfig
{
    std::string benchmarkTarget; // C++ only: a Google Benchmark target compared against the baseline
    std::vector<std::string> forcedProfiles;
    json stepOverrides = json::object();
    json extraSteps = json::array();
    json runOverrides = json::object(); // profile id -> {"project": {...}}
};

std::optional<ProjectConfig> loadProjectConfig(const fs::path& configRoot, ProjectConfigInfo& info)
{
    const fs::path path = configRoot / ".agentic_ide" / "config.json";
    const std::optional<std::string> text = readSmallFile(path);
    if(!text)
        return std::nullopt;
    info.present = true;

    const json config = json::parse(*text, nullptr, false);
    if(config.is_discarded() || !config.is_object())
    {
        info.error = ".agentic_ide/config.json is not valid JSON";
        return std::nullopt;
    }

    ProjectConfig parsed;
    if(config.contains("profiles"))
    {
        if(!isStringArray(config["profiles"]))
        {
            info.error = ".agentic_ide/config.json: 'profiles' must be a list of profile ids";
            return std::nullopt;
        }
        parsed.forcedProfiles = strings(config["profiles"]);
    }
    if(config.contains("steps"))
    {
        if(!config["steps"].is_object() || !std::ranges::all_of(config["steps"], [](const json& perProfile) { return perProfile.is_object(); }))
        {
            info.error = ".agentic_ide/config.json: 'steps' must map profile ids to step changes";
            return std::nullopt;
        }
        parsed.stepOverrides = config["steps"];
    }
    if(config.contains("run"))
    {
        const json& run = config["run"];
        if(!run.is_object() || !std::ranges::all_of(run, [](const json& perProfile) { return perProfile.is_object(); }))
        {
            info.error = ".agentic_ide/config.json: 'run' must map profile ids to run settings";
            return std::nullopt;
        }
        parsed.runOverrides = run;
        for(const auto& [profileId, perProfile] : run.items())
        {
            if(perProfile.contains("project"))
                listCommands(perProfile["project"], profileId + " run", info.commands);
        }
    }
    if(config.contains("benchmark_target"))
    {
        const json& target = config["benchmark_target"];
        const bool valid = target.is_string() && !target.get_ref<const std::string&>().empty()
            && std::ranges::all_of(target.get_ref<const std::string&>(), [](char character) { return std::isalnum(static_cast<unsigned char>(character)) != 0 || character == '_' || character == '-'; });
        if(!valid)
        {
            info.error = ".agentic_ide/config.json: 'benchmark_target' must be a CMake target name";
            return std::nullopt;
        }
        parsed.benchmarkTarget = target.get<std::string>();
        info.commands.push_back("cmake --build <build> --target " + parsed.benchmarkTarget);
    }
    if(config.contains("extra_steps"))
    {
        std::string error;
        if(!validateSteps(config["extra_steps"], ".agentic_ide/config.json extra_steps", error))
        {
            info.error = error;
            return std::nullopt;
        }
        parsed.extraSteps = config["extra_steps"];
    }

    // Everything the project can make the IDE run, shown before the user trusts it.
    for(const auto& [profileId, perStep] : parsed.stepOverrides.items())
    {
        for(const auto& [stepId, change] : perStep.items())
            listCommands(change, profileId + " " + stepId, info.commands);
    }
    for(const json& step : parsed.extraSteps)
        listCommands(step, step["id"].get<std::string>(), info.commands);
    return parsed;
}

// Applies the project's changes to one profile's steps; the result is validated again.
json applyOverrides(const json& steps, const json& overrides, const std::string& profileId, ProjectConfigInfo& info)
{
    if(!overrides.contains(profileId))
        return steps;

    json merged = steps;
    for(json& step : merged)
    {
        const std::string id = step["id"].get<std::string>();
        if(overrides[profileId].contains(id) && overrides[profileId][id].is_object())
            step.update(overrides[profileId][id]);
    }
    std::string error;
    if(!validateSteps(merged, ".agentic_ide/config.json steps." + profileId, error))
    {
        info.error = error;
        return steps;
    }
    return merged;
}

// The C++ benchmark step: build one Google Benchmark target and run it with JSON output. The verifier
// runs google-benchmark steps twice, in the agent's worktree and in a clean checkout of HEAD, and compares.
json benchmarkStep(const std::string& target)
{
    return {
        {"id", "benchmark"},
        {"name", "Benchmark"},
        {"caption", target + " vs HEAD"},
        {"pre", json::array({
            json::array({"cmake", "-S", "{root}", "-B", "{build_dir}/bench", "-DCMAKE_BUILD_TYPE=Release"}),
            json::array({"cmake", "--build", "{build_dir}/bench", "--parallel", "--config", "Release", "--target", target}),
        })},
        {"run", json::array({"{build_dir}/bench/" + target, "--benchmark_format=json", "--benchmark_repetitions=3", "--benchmark_report_aggregates_only=true"})},
        {"format", "google-benchmark"},
        {"tools", json::array({"cmake"})},
        {"needs", json::array({"test"})},
        {"timeout_seconds", 1800},
    };
}

std::vector<std::pair<const Profile*, std::string>> findInstances(const fs::path& root, const ProfileRegistry& registry, const std::vector<std::string>& forced)
{
    std::vector<std::pair<const Profile*, std::string>> instances;
    if(!forced.empty())
    {
        for(const std::string& id : forced)
        {
            if(const Profile* profile = registry.find(id))
                instances.emplace_back(profile, "");
        }
        return instances;
    }

    std::set<std::string> ignored(alwaysSkippedDirectories.begin(), alwaysSkippedDirectories.end());
    for(const Profile& profile : registry.profiles())
        ignored.insert(profile.ignoreDirs.begin(), profile.ignoreDirs.end());

    std::vector<std::string> subdirectories;
    std::error_code error;
    for(const fs::directory_entry& entry : fs::directory_iterator(root, fs::directory_options::skip_permission_denied, error))
    {
        const std::string name = entry.path().filename().string();
        if(entry.is_directory(error) && !name.starts_with('.') && !ignored.contains(name))
            subdirectories.push_back(name);
    }
    std::ranges::sort(subdirectories);

    for(const Profile& profile : registry.profiles())
    {
        // A marker in the root means one project; otherwise each matching subfolder is its own.
        if(anyFileMatches(root, profile.markers))
        {
            instances.emplace_back(&profile, "");
            continue;
        }
        for(const std::string& subdirectory : subdirectories)
        {
            if(anyFileMatches(root / subdirectory, profile.markers))
                instances.emplace_back(&profile, subdirectory);
        }
    }
    // The root first, then folders by name: the order the UI shows them in.
    std::ranges::stable_sort(instances, {}, [](const auto& instance) { return instance.second; });
    return instances;
}

// Without any build file, the languages of the source files themselves: every profile with at
// least a quarter as many files as the most common one, most files first. A stray script in a
// C project does not make it a Python project.
std::vector<const Profile*> languagesOfFiles(const fs::path& root, const ProfileRegistry& registry)
{
    constexpr size_t maximumFilesLooked = 5000;
    std::set<std::string> ignored(alwaysSkippedDirectories.begin(), alwaysSkippedDirectories.end());
    for(const Profile& profile : registry.profiles())
        ignored.insert(profile.ignoreDirs.begin(), profile.ignoreDirs.end());

    std::map<const Profile*, size_t> counts;
    size_t looked = 0;
    std::error_code error;
    fs::recursive_directory_iterator iterator(root, fs::directory_options::skip_permission_denied, error);
    for(const fs::recursive_directory_iterator end; !error && iterator != end && looked < maximumFilesLooked; iterator.increment(error))
    {
        const std::string name = iterator->path().filename().string();
        if(iterator->is_directory(error))
        {
            if(name.starts_with('.') || ignored.contains(name))
                iterator.disable_recursion_pending();
            continue;
        }
        ++looked;
        const std::string extension = iterator->path().extension().string();
        if(extension.empty())
            continue;
        for(const Profile& profile : registry.profiles())
        {
            if(std::ranges::find(profile.extensions, extension) != profile.extensions.end())
                ++counts[&profile];
        }
    }

    size_t most = 0;
    for(const auto& [profile, count] : counts)
        most = std::max(most, count);
    std::vector<std::pair<const Profile*, size_t>> chosen;
    for(const auto& [profile, count] : counts)
    {
        if(count * 4 >= most)
            chosen.emplace_back(profile, count);
    }
    std::ranges::stable_sort(chosen, std::ranges::greater{}, [](const auto& entry) { return entry.second; });
    std::vector<const Profile*> profiles;
    for(const auto& [profile, count] : chosen)
        profiles.push_back(profile);
    return profiles;
}

} // namespace

namespace
{

std::optional<Profile> parseProfileUnchecked(const json& value, std::string_view source, std::string& error)
{
    const auto fail = [&](const std::string& message) -> std::optional<Profile>
    {
        error = std::string(source) + ": " + message;
        return std::nullopt;
    };

    if(!value.is_object())
        return fail("a profile must be a JSON object");
    if(value.value("schema_version", 0) != 1)
        return fail("'schema_version' must be 1");
    if(!value.contains("id") || !value["id"].is_string() || !isIdentifier(value["id"].get<std::string>()))
        return fail("'id' must be lower case letters, digits and '-'");
    if(!value.contains("name") || !value["name"].is_string() || value["name"].get<std::string>().empty())
        return fail("'name' is required");
    if(!value.contains("markers") || !isStringArray(value["markers"], false))
        return fail("'markers' must be a non-empty list of file names");
    if(!value.contains("extensions") || !isStringArray(value["extensions"], false))
        return fail("'extensions' must be a non-empty list");
    for(const char* key : {"file_names", "ignore_dirs", "agent_commands"})
    {
        if(value.contains(key) && !isStringArray(value[key]))
            return fail(std::string("'") + key + "' must be a list of strings");
    }

    Profile profile;
    profile.id = value["id"].get<std::string>();
    profile.name = value["name"].get<std::string>();
    profile.source = std::string(source);
    profile.markers = strings(value["markers"]);
    profile.extensions = strings(value["extensions"]);
    profile.fileNames = strings(value.value("file_names", json::array()));
    profile.ignoreDirs = strings(value.value("ignore_dirs", json::array()));
    profile.monacoLanguage = value.value("monaco_language", "");
    profile.agentCommands = strings(value.value("agent_commands", json::array()));

    if(!std::ranges::all_of(profile.markers, isFileName) || !std::ranges::all_of(profile.fileNames, isFileName))
        return fail("markers and file names must be names, not paths");
    if(!std::ranges::all_of(profile.extensions, [](const std::string& extension) { return extension.size() >= 2 && extension.front() == '.'; }))
        return fail("extensions must start with a dot, like \".py\"");

    for(const json& rule : value.value("version", json::array()))
    {
        if(!rule.is_object() || !rule.contains("file") || !rule.contains("pattern") || !rule.contains("label"))
            return fail("each version rule needs 'file', 'pattern' and 'label'");
        VersionRule parsed{rule["file"].get<std::string>(), rule["pattern"].get<std::string>(), rule["label"].get<std::string>()};
        if(!isFileName(parsed.file))
            return fail("version rule file must be a name, not a path");
        if(parsed.label.find("{1}") == std::string::npos)
            return fail("version label must contain {1}");
        try
        {
            std::regex compiled(parsed.pattern, std::regex::ECMAScript);
            if(compiled.mark_count() < 1)
                return fail("version pattern '" + parsed.pattern + "' has no capture group");
        }
        catch(const std::regex_error&)
        {
            return fail("version pattern '" + parsed.pattern + "' is not a valid regular expression");
        }
        profile.versionRules.push_back(std::move(parsed));
    }

    if(!value.contains("steps") || !validateSteps(value["steps"], source, error))
        return error.empty() ? fail("'steps' is required") : std::nullopt;
    profile.steps = value["steps"];

    if(value.contains("run"))
    {
        if(!validateRun(value["run"], source, error))
            return std::nullopt;
        profile.run = value["run"];
    }
    if(value.contains("lsp"))
    {
        if(!validateLsp(value["lsp"], source, error))
            return std::nullopt;
        profile.lsp = value["lsp"];
    }

    for(const json& variant : value.value("variants", json::array()))
    {
        if(!variant.is_object() || !variant.contains("when") || !isStringArray(variant["when"], false) || !variant.contains("steps"))
            return fail("each variant needs 'when' and 'steps'");
        if(!validateSteps(variant["steps"], std::string(source) + " variant", error))
            return std::nullopt;
        Variant parsed;
        parsed.when = strings(variant["when"]);
        parsed.name = variant.value("name", "");
        parsed.steps = variant["steps"];
        if(variant.contains("agent_commands"))
            parsed.agentCommands = strings(variant["agent_commands"]);
        profile.variants.push_back(std::move(parsed));
    }
    return profile;
}

} // namespace

std::optional<Profile> parseProfile(const json& value, std::string_view source, std::string& error)
{
    // A user profile with a wrong type somewhere must be reported, never crash the core.
    try
    {
        return parseProfileUnchecked(value, source, error);
    }
    catch(const json::exception& problem)
    {
        error = std::string(source) + ": " + problem.what();
        return std::nullopt;
    }
}

std::optional<std::string_view> builtinProfileText(std::string_view id)
{
    for(const BuiltinProfileFile& file : builtinProfileFiles())
    {
        const json value = json::parse(file.json, nullptr, false);
        if(value.is_object() && value.contains("id") && value["id"].is_string() && value["id"].get<std::string>() == id)
            return file.json;
    }
    return std::nullopt;
}

bool checkProfileText(std::string_view text, std::string_view fileName, std::string& error)
{
    error.clear();
    const json value = json::parse(text, nullptr, false);
    if(value.is_discarded())
    {
        error = std::string(fileName) + ": invalid JSON";
        return false;
    }
    return parseProfile(value, fileName, error).has_value();
}

const Profile* ProfileRegistry::find(std::string_view id) const noexcept
{
    const auto found = std::ranges::find(all, id, &Profile::id);
    return found == all.end() ? nullptr : &*found;
}

void ProfileRegistry::add(Profile profile)
{
    const auto existing = std::ranges::find(all, profile.id, &Profile::id);
    if(existing != all.end())
        *existing = std::move(profile);
    else
        all.push_back(std::move(profile));
}

ProfileRegistry ProfileRegistry::load(const std::optional<std::filesystem::path>& userDirectory)
{
    ProfileRegistry registry;
    for(const BuiltinProfileFile& file : builtinProfileFiles())
    {
        std::string error;
        const json value = json::parse(file.json, nullptr, false);
        if(std::optional<Profile> profile = parseProfile(value, file.name, error))
            registry.add(std::move(*profile));
        else
            registry.problems.push_back(error.empty() ? std::string(file.name) + ": invalid JSON" : error);
    }

    std::error_code fileError;
    if(!userDirectory || !fs::is_directory(*userDirectory, fileError))
        return registry;

    std::vector<fs::path> files;
    for(const fs::directory_entry& entry : fs::directory_iterator(*userDirectory, fs::directory_options::skip_permission_denied, fileError))
    {
        if(entry.is_regular_file(fileError) && entry.path().extension() == ".json")
            files.push_back(entry.path());
    }
    std::ranges::sort(files);

    for(const fs::path& path : files)
    {
        const std::string source = path.filename().string();
        const std::optional<std::string> text = readSmallFile(path);
        const json value = text ? json::parse(*text, nullptr, false) : json();
        std::string error;
        if(value.is_discarded() || !text)
            registry.problems.push_back(source + ": not valid JSON");
        else if(std::optional<Profile> profile = parseProfile(value, source, error))
            registry.add(std::move(*profile));
        else
            registry.problems.push_back(error);
    }
    return registry;
}

Detection detectProject(const std::filesystem::path& root, const ProfileRegistry& registry, const std::optional<std::filesystem::path>& configRoot, Platform platform)
{
    Detection detection;
    detection.profileErrors = registry.errors();
    std::optional<ProjectConfig> config;
    try
    {
        if(configRoot)
            config = loadProjectConfig(*configRoot, detection.config);
    }
    catch(const json::exception& problem)
    {
        detection.config.error = std::string(".agentic_ide/config.json: ") + problem.what();
    }
    const std::vector<std::string> forced = config ? config->forcedProfiles : std::vector<std::string>{};

    // No build file anywhere: the language still comes from the files, so the editor, the Run
    // button and the toolchain list work. Verification needs a build file, so it gets no steps.
    std::vector<std::pair<const Profile*, std::string>> instances = findInstances(root, registry, forced);
    std::set<const Profile*> fromFilesOnly;
    if(instances.empty() && forced.empty())
    {
        for(const Profile* profile : languagesOfFiles(root, registry))
        {
            instances.emplace_back(profile, "");
            fromFilesOnly.insert(profile);
        }
    }

    for(const auto& [profile, relativeDirectory] : instances)
    {
        const fs::path directory = relativeDirectory.empty() ? root : root / relativeDirectory;
        if(fromFilesOnly.contains(profile))
        {
            DetectedLanguage language;
            language.id = profile->id;
            language.name = profile->name;
            language.monacoLanguage = profile->monacoLanguage;
            language.variant = "no build file";
            language.fromFilesOnly = true;
            if(profile->lsp.is_object())
                language.lsp = resolveLsp(profile->lsp, platform);
            mergeInto(detection.agentCommands, profile->agentCommands);
            detection.languages.push_back(std::move(language));
            continue;
        }
        DetectedLanguage language;
        language.id = profile->id;
        language.name = profile->name;
        language.directory = relativeDirectory;
        language.monacoLanguage = profile->monacoLanguage;
        language.versionLabel = readVersion(directory, profile->versionRules);

        json steps = profile->steps;
        std::vector<std::string> agentCommands = profile->agentCommands;
        for(const Variant& variant : profile->variants)
        {
            if(anyFileMatches(directory, variant.when))
            {
                steps = variant.steps;
                language.variant = variant.name;
                if(variant.agentCommands)
                    agentCommands = *variant.agentCommands;
                break;
            }
        }
        if(config)
        {
            steps = applyOverrides(steps, config->stepOverrides, profile->id, detection.config);
            const bool hasTests = std::ranges::any_of(steps, [](const json& step) { return step["id"] == "test"; });
            if(profile->id == "cpp" && !config->benchmarkTarget.empty() && hasTests)
                steps.push_back(benchmarkStep(config->benchmarkTarget));
        }

        for(const json& step : steps)
        {
            if(std::optional<ResolvedStep> resolved = resolveStep(step, profile->id, profile->extensions, directory, relativeDirectory, platform))
                language.steps.push_back(std::move(*resolved));
        }
        if(profile->lsp.is_object())
            language.lsp = resolveLsp(profile->lsp, platform);

        // The Run button for the whole project: the profile's rule, changed by config.json if trusted.
        json projectRun = profile->run.is_object() ? profile->run.value("project", json()) : json();
        if(config && config->runOverrides.contains(profile->id) && config->runOverrides[profile->id].contains("project"))
        {
            json changed = projectRun.is_object() ? projectRun : json::object();
            changed.update(config->runOverrides[profile->id]["project"]);
            std::string error;
            if(validateRunRule(changed, false, ".agentic_ide/config.json run." + profile->id + ".project", error))
                projectRun = changed;
            else
                detection.config.error = error;
        }
        if(projectRun.is_object())
        {
            const std::vector<std::string> whenFiles = strings(projectRun.value("when_files", json::array()));
            if(whenFiles.empty() || anyFileMatches(directory, whenFiles))
                language.run = resolveRunRule(projectRun, platform);
        }

        mergeInto(detection.agentCommands, agentCommands);
        detection.languages.push_back(std::move(language));
    }

    if(config)
    {
        for(const json& step : config->extraSteps)
        {
            if(std::optional<ResolvedStep> resolved = resolveStep(step, "project", {}, root, "", platform))
                detection.extraSteps.push_back(std::move(*resolved));
        }
    }

    // What to scan: the detected languages, or every known language when none matched,
    // so an unrecognised project still shows its source files.
    std::vector<const Profile*> scanned;
    for(const DetectedLanguage& language : detection.languages)
        scanned.push_back(registry.find(language.id));
    if(scanned.empty())
    {
        for(const Profile& profile : registry.profiles())
            scanned.push_back(&profile);
    }
    for(const Profile* profile : scanned)
    {
        mergeInto(detection.scanExtensions, profile->extensions);
        mergeInto(detection.scanFileNames, profile->fileNames);
        mergeInto(detection.scanIgnoreDirs, profile->ignoreDirs);
    }
    for(const Profile& profile : registry.profiles())
    {
        if(profile.lsp.is_object())
        {
            for(const json& editorLanguage : profile.lsp["languages"])
            {
                const std::string id = editorLanguage.get<std::string>();
                if(detection.lspByLanguage.contains(id))
                    continue;
                json resolved = resolveLsp(profile.lsp, platform);
                resolved["profile"] = profile.id;
                resolved["name"] = profile.name;
                detection.lspByLanguage[id] = std::move(resolved);
            }
        }
        if(profile.run.is_object() && profile.run.contains("file"))
        {
            for(const json& rule : profile.run["file"])
            {
                json resolved = resolveRunRule(rule, platform);
                resolved["profile"] = profile.id;
                resolved["name"] = profile.name;
                detection.runFiles.push_back(std::move(resolved));
            }
        }
        for(const std::string& extension : profile.extensions)
        {
            if(!profile.monacoLanguage.empty())
                detection.monacoByExtension.try_emplace(extension, profile.monacoLanguage);
        }
    }
    return detection;
}

bool validateRun(const nlohmann::json& run, std::string_view where, std::string& error)
{
    const std::string place = std::string(where) + " run";
    if(!run.is_object())
    {
        error = place + ": 'run' must be an object";
        return false;
    }
    for(const auto& [key, value] : run.items())
    {
        if(key != "file" && key != "project")
        {
            error = place + ": unknown field '" + key + "'";
            return false;
        }
    }
    if(run.contains("file"))
    {
        if(!run["file"].is_array())
        {
            error = place + ": 'file' must be a list of rules";
            return false;
        }
        for(const json& rule : run["file"])
        {
            if(!validateRunRule(rule, true, place + ".file", error))
                return false;
        }
    }
    return !run.contains("project") || validateRunRule(run["project"], false, place + ".project", error);
}

bool validateLsp(const nlohmann::json& lsp, std::string_view where, std::string& error)
{
    const auto fail = [&](const std::string& message)
    {
        error = std::string(where) + " lsp: " + message;
        return false;
    };
    if(!lsp.is_object())
        return fail("'lsp' must be an object");
    static const std::set<std::string, std::less<>> known{"command", "command_windows", "languages", "compile_commands", "initialization_options", "settings", "tools", "runs_project_code"};
    for(const auto& [key, value] : lsp.items())
    {
        if(!known.contains(key))
            return fail("unknown field '" + key + "'");
    }
    if(!lsp.contains("command") || !isStringArray(lsp["command"], false))
        return fail("'command' must be a non-empty list of strings");
    if(lsp.contains("command_windows") && !isStringArray(lsp["command_windows"], false))
        return fail("'command_windows' must be a non-empty list of strings");
    if(!lsp.contains("languages") || !isStringArray(lsp["languages"], false))
        return fail("'languages' must name the editor languages it serves");
    if(lsp.contains("compile_commands") && !lsp["compile_commands"].is_boolean())
        return fail("'compile_commands' must be true or false");
    for(const char* key : {"initialization_options", "settings"})
    {
        if(lsp.contains(key) && !lsp[key].is_object())
            return fail(std::string("'") + key + "' must be an object");
    }
    if(lsp.contains("tools") && !isStringArray(lsp["tools"]))
        return fail("'tools' must be a list of strings");
    if(lsp.contains("runs_project_code")
        && (!isStringArray(lsp["runs_project_code"]) || !std::ranges::all_of(lsp["runs_project_code"], [](const json& name) { return isFileName(name.get<std::string>()); })))
        return fail("'runs_project_code' must be a list of file names");
    return true;
}

nlohmann::json resolveLsp(const nlohmann::json& lsp, Platform platform)
{
    const json& command = platform == Platform::Windows && lsp.contains("command_windows") ? lsp["command_windows"] : lsp["command"];
    json tools = lsp.contains("tools") ? lsp["tools"] : json::array({command[0]});
    return {
        {"command", command},
        {"languages", lsp["languages"]},
        {"compile_commands", lsp.value("compile_commands", false)},
        {"initialization_options", lsp.value("initialization_options", json::object())},
        {"settings", lsp.value("settings", json::object())},
        {"tools", std::move(tools)},
        {"runs_project_code", lsp.value("runs_project_code", json::array())},
    };
}

nlohmann::json resolveRunRule(const nlohmann::json& rule, Platform platform)
{
    const bool windows = platform == Platform::Windows;
    const auto pick = [&](const char* key) -> json
    {
        const std::string windowsKey = std::string(key) + "_windows";
        if(windows && rule.contains(windowsKey))
            return rule[windowsKey];
        return rule.value(key, json::array());
    };

    json resolved = {
        {"configure", pick("configure")},
        {"build", pick("build")},
        {"run", pick("run")},
        {"format", rule.value("format", "gcc")},
        {"env", rule.value("env", json::object())},
    };
    // Default tools: the first word of every command that is a plain program name.
    std::vector<std::string> tools;
    if(rule.contains("tools"))
        tools = strings(rule["tools"]);
    else
    {
        std::vector<std::vector<std::string>> commands;
        for(const json& command : resolved["configure"])
            commands.push_back(strings(command));
        for(const json& command : resolved["build"])
            commands.push_back(strings(command));
        commands.push_back(strings(resolved["run"]));
        for(const std::vector<std::string>& command : commands)
        {
            const std::string& program = command.front();
            const bool plainName = program.find_first_of("{/\\") == std::string::npos;
            if(plainName && std::ranges::find(tools, program) == tools.end())
                tools.push_back(program);
        }
    }
    resolved["tools"] = tools;
    for(const char* key : {"extensions", "scaffold", "targets", "project_markers", "debug"})
    {
        if(rule.contains(key))
            resolved[key] = rule[key];
    }
    return resolved;
}

nlohmann::json toJson(const ResolvedStep& step)
{
    return {
        {"profile", step.profileId},
        {"id", step.id},
        {"name", step.name},
        {"caption", step.caption},
        {"pre", step.pre},
        {"run", step.run},
        {"format", step.format},
        {"report", step.report},
        {"needs", step.needs},
        {"tools", step.tools},
        {"files_extensions", step.filesExtensions},
        {"optional", step.optional},
        {"timeout_seconds", step.timeoutSeconds},
        {"env", step.env},
        {"directory", step.directory},
    };
}

nlohmann::json toJson(const Detection& detection)
{
    json languages = json::array();
    for(const DetectedLanguage& language : detection.languages)
    {
        json steps = json::array();
        for(const ResolvedStep& step : language.steps)
            steps.push_back(toJson(step));
        languages.push_back({
            {"id", language.id},
            {"name", language.name},
            {"directory", language.directory},
            {"variant", language.variant},
            {"from_files_only", language.fromFilesOnly},
            {"version", language.versionLabel},
            {"monaco_language", language.monacoLanguage},
            {"steps", std::move(steps)},
            {"run", language.run},
            {"lsp", language.lsp},
        });
    }
    json extraSteps = json::array();
    for(const ResolvedStep& step : detection.extraSteps)
        extraSteps.push_back(toJson(step));

    return {
        {"languages", std::move(languages)},
        {"extra_steps", std::move(extraSteps)},
        {"agent_commands", detection.agentCommands},
        {"scan", {{"extensions", detection.scanExtensions}, {"file_names", detection.scanFileNames}, {"ignore_dirs", detection.scanIgnoreDirs}}},
        {"monaco", detection.monacoByExtension},
        {"run_files", detection.runFiles},
        {"lsp_by_language", detection.lspByLanguage},
        {"config", {{"present", detection.config.present}, {"error", detection.config.error}, {"commands", detection.config.commands}}},
        {"profile_errors", detection.profileErrors},
    };
}

std::string cxxStandardOf(const Detection& detection)
{
    for(const DetectedLanguage& language : detection.languages)
    {
        if(language.id == "cpp" && language.versionLabel.starts_with("C++"))
            return language.versionLabel.substr(3);
    }
    return {};
}

} // namespace agentcore
