#include "agentcore/profiles.hpp"

#include <gtest/gtest.h>

#include <fstream>

namespace agentcore
{
namespace
{

namespace fs = std::filesystem;
using json = nlohmann::json;

class ProfileTest : public ::testing::Test
{
protected:
    void SetUp() override
    {
        const std::string name = ::testing::UnitTest::GetInstance()->current_test_info()->name();
        root = fs::temp_directory_path() / ("agentcore_profiles_" + name);
        fs::remove_all(root);
        fs::create_directories(root);
    }

    void TearDown() override
    {
        fs::remove_all(root);
    }

    void write(const fs::path& relative, std::string_view content)
    {
        fs::create_directories((root / relative).parent_path());
        std::ofstream stream(root / relative, std::ios::binary);
        stream << content;
    }

    Detection detect(Platform platform = Platform::Linux)
    {
        return detectProject(root, ProfileRegistry::load(std::nullopt), root, platform);
    }

    fs::path root;
};

json minimalProfile()
{
    return json::parse(R"({
        "schema_version": 1,
        "id": "zig",
        "name": "Zig",
        "markers": ["build.zig"],
        "extensions": [".zig"],
        "steps": [
            {"id": "build", "name": "Build", "run": ["zig", "build"], "format": "gcc"},
            {"id": "test", "name": "Tests", "run": ["zig", "build", "test"], "format": "exit-code", "needs": ["build"]}
        ]
    })");
}

const ResolvedStep* findStep(const DetectedLanguage& language, std::string_view id)
{
    for(const ResolvedStep& step : language.steps)
    {
        if(step.id == id)
            return &step;
    }
    return nullptr;
}

TEST(Profiles, BuiltinProfilesAreValid)
{
    const ProfileRegistry registry = ProfileRegistry::load(std::nullopt);
    EXPECT_TRUE(registry.errors().empty()) << registry.errors().front();
    for(const char* id : {"cpp", "rust", "python", "javascript", "go", "java"})
        EXPECT_NE(registry.find(id), nullptr) << id;
}

TEST(Profiles, BuiltinTextsCanBeEditedAndChecked)
{
    for(const char* id : {"cpp", "rust", "python", "javascript", "go", "java"})
    {
        const std::optional<std::string_view> text = builtinProfileText(id);
        ASSERT_TRUE(text.has_value()) << id;
        std::string error;
        EXPECT_TRUE(checkProfileText(*text, std::string(id) + ".json", error)) << error;
    }
    EXPECT_FALSE(builtinProfileText("zig").has_value());

    std::string error;
    EXPECT_FALSE(checkProfileText("{ \"id\": ", "cpp.json", error));
    EXPECT_EQ(error, "cpp.json: invalid JSON");
    EXPECT_FALSE(checkProfileText(R"({"schema_version": 1, "id": "cpp"})", "cpp.json", error));
    EXPECT_FALSE(error.empty());
    EXPECT_TRUE(checkProfileText(minimalProfile().dump(), "zig.json", error)) << error;
}

TEST(Profiles, AcceptsMinimalProfile)
{
    std::string error;
    const std::optional<Profile> profile = parseProfile(minimalProfile(), "zig.json", error);
    ASSERT_TRUE(profile.has_value()) << error;
    EXPECT_EQ(profile->id, "zig");
    EXPECT_EQ(profile->steps.size(), 2u);
}

TEST(Profiles, RejectsBrokenProfiles)
{
    const auto rejects = [](json profile, std::string_view expected)
    {
        std::string error;
        EXPECT_FALSE(parseProfile(profile, "bad.json", error).has_value());
        EXPECT_NE(error.find(expected), std::string::npos) << error;
    };

    json profile = minimalProfile();
    profile["steps"][1]["needs"] = json::array({"lint"});
    rejects(profile, "not an earlier step");

    profile = minimalProfile();
    profile["steps"][0]["format"] = "xml";
    rejects(profile, "unknown 'format'");

    profile = minimalProfile();
    profile["steps"][1]["report"] = "file";
    rejects(profile, "never uses {report}");

    profile = minimalProfile();
    profile["markers"] = json::array({"../secret"});
    rejects(profile, "names, not paths");

    profile = minimalProfile();
    profile["version"] = json::array({{{"file", "build.zig"}, {"pattern", "(unclosed"}, {"label", "Zig {1}"}}});
    rejects(profile, "not a valid regular expression");

    profile = minimalProfile();
    profile["steps"][0]["optional"] = "yes";
    rejects(profile, "true or false");

    profile = minimalProfile();
    profile["steps"][0]["timeout_seconds"] = 1;
    rejects(profile, "timeout_seconds");
}

TEST_F(ProfileTest, UserProfileReplacesBuiltin)
{
    const fs::path directory = root / "profiles";
    fs::create_directories(directory);
    json python = minimalProfile();
    python["id"] = "python";
    python["name"] = "My Python";
    std::ofstream(directory / "python.json") << python.dump();
    std::ofstream(directory / "broken.json") << "{ not json";

    const ProfileRegistry registry = ProfileRegistry::load(directory);
    ASSERT_NE(registry.find("python"), nullptr);
    EXPECT_EQ(registry.find("python")->name, "My Python");
    EXPECT_EQ(registry.find("python")->source, "python.json");
    ASSERT_EQ(registry.errors().size(), 1u);
    EXPECT_NE(registry.errors().front().find("broken.json"), std::string::npos);
}

TEST_F(ProfileTest, DetectsCppWithStandard)
{
    write("CMakeLists.txt", "project(engine)\nset(CMAKE_CXX_STANDARD 23)\n");
    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 1u);
    const DetectedLanguage& cpp = detection.languages.front();
    EXPECT_EQ(cpp.id, "cpp");
    EXPECT_EQ(cpp.versionLabel, "C++23");
    EXPECT_EQ(cxxStandardOf(detection), "23");
    ASSERT_NE(findStep(cpp, "sanitizers"), nullptr);
    EXPECT_EQ(findStep(cpp, "test")->report, "file");
    EXPECT_NE(std::ranges::find(detection.agentCommands, "ctest"), detection.agentCommands.end());
}

TEST_F(ProfileTest, WindowsUsesWindowsCommandsAndDropsUnsupportedSteps)
{
    write("CMakeLists.txt", "project(engine)\n");
    const Detection detection = detect(Platform::Windows);
    const DetectedLanguage& cpp = detection.languages.front();
    EXPECT_EQ(findStep(cpp, "sanitizers"), nullptr);
    const ResolvedStep* build = findStep(cpp, "build");
    ASSERT_NE(build, nullptr);
    ASSERT_FALSE(build->pre.empty());
    EXPECT_NE(std::ranges::find(build->pre.front(), "-DCMAKE_CXX_FLAGS=/W4 /EHsc"), build->pre.front().end());
}

TEST_F(ProfileTest, DetectsMixedRepositoryInSubfolders)
{
    write("backend/Cargo.toml", "[package]\nname = \"api\"\nedition = \"2021\"\n");
    write("frontend/package.json", "{}");
    write("frontend/tsconfig.json", "{}");
    write("node_modules/left-pad/package.json", "{}");
    write(".hidden/go.mod", "module x\n");

    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 2u);
    EXPECT_EQ(detection.languages[0].id, "rust");
    EXPECT_EQ(detection.languages[0].directory, "backend");
    EXPECT_EQ(detection.languages[0].versionLabel, "Rust 2021 edition");
    EXPECT_EQ(detection.languages[1].id, "javascript");
    EXPECT_EQ(detection.languages[1].directory, "frontend");
    EXPECT_NE(findStep(detection.languages[1], "types"), nullptr); // tsconfig.json is there
}

TEST_F(ProfileTest, StepWithWhenFilesIsDroppedWithoutThem)
{
    write("package.json", "{}");
    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 1u);
    EXPECT_EQ(findStep(detection.languages.front(), "types"), nullptr);
}

TEST_F(ProfileTest, PicksJavaVariant)
{
    write("pom.xml", "<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>");
    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 1u);
    EXPECT_EQ(detection.languages.front().variant, "Maven");
    EXPECT_EQ(detection.languages.front().versionLabel, "Java 21");
    EXPECT_EQ(findStep(detection.languages.front(), "build")->run.front(), "mvn");
}

TEST_F(ProfileTest, FilesWithoutABuildFileStillNameTheLanguage)
{
    write("list.c", "int main(void) { return 0; }\n");
    write("list.h", "#pragma once\n");
    write("queue/queue.cpp", "int x;\n");
    write("queue/queue.hpp", "#pragma once\n");
    write("stack.c", "int z;\n");
    write("tools/plot.py", "print(1)\n");
    write("build/generated.c", "int y;\n");

    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 1u); // one Python script is not a Python project
    const DetectedLanguage& cpp = detection.languages.front();
    EXPECT_EQ(cpp.id, "cpp");
    EXPECT_TRUE(cpp.fromFilesOnly);
    EXPECT_EQ(cpp.variant, "no build file");
    EXPECT_TRUE(cpp.steps.empty());
    EXPECT_TRUE(cpp.run.is_null());
    EXPECT_EQ(cpp.lsp["command"][0], "clangd"); // autocomplete works without a build file
    EXPECT_EQ(toJson(detection)["languages"][0]["from_files_only"], true);
}

TEST_F(ProfileTest, LanguageServersComeWithTheLanguages)
{
    write("CMakeLists.txt", "project(x)\n");
    const Detection detection = detect();
    const json& lsp = detection.languages.front().lsp;
    ASSERT_TRUE(lsp.is_object());
    EXPECT_EQ(lsp["command"][0], "clangd");
    EXPECT_EQ(lsp["compile_commands"], true);
    EXPECT_EQ(lsp["tools"], json::array({"clangd"}));
    EXPECT_NE(std::ranges::find(lsp["command"], "--compile-commands-dir={compile_commands_dir}"), lsp["command"].end());

    // Any profile's server for an editor language, for files outside the detected languages.
    EXPECT_EQ(detection.lspByLanguage["python"]["command"][0], "basedpyright-langserver");
    EXPECT_EQ(detection.lspByLanguage["python"]["profile"], "python");
    EXPECT_EQ(detection.lspByLanguage["c"]["profile"], "cpp");
    EXPECT_FALSE(detection.lspByLanguage.contains("typescript")); // Monaco serves TypeScript itself
    EXPECT_TRUE(toJson(detection).contains("lsp_by_language"));
}

TEST(Profiles, RejectsBrokenLanguageServers)
{
    const auto rejects = [](const json& lsp, std::string_view expected)
    {
        json profile = minimalProfile();
        profile["lsp"] = lsp;
        std::string error;
        EXPECT_FALSE(parseProfile(profile, "bad.json", error).has_value());
        EXPECT_NE(error.find(expected), std::string::npos) << error;
    };
    rejects(json::parse(R"({"languages": ["zig"]})"), "'command'");
    rejects(json::parse(R"({"command": ["zls"]})"), "'languages'");
    rejects(json::parse(R"({"command": ["zls"], "languages": ["zig"], "port": 4})"), "unknown field 'port'");
    rejects(json::parse(R"({"command": ["zls"], "languages": ["zig"], "settings": []})"), "'settings'");
}

TEST_F(ProfileTest, UnknownProjectScansEveryKnownExtension)
{
    write("notes.txt", "hello");
    const Detection detection = detect();
    EXPECT_TRUE(detection.languages.empty());
    EXPECT_NE(std::ranges::find(detection.scanExtensions, ".py"), detection.scanExtensions.end());
    EXPECT_NE(std::ranges::find(detection.scanExtensions, ".cpp"), detection.scanExtensions.end());
    EXPECT_EQ(detection.monacoByExtension.at(".rs"), "rust");
}

TEST_F(ProfileTest, ProjectConfigOverridesAndListsCommands)
{
    write("go.mod", "module example.com/app\n\ngo 1.22\n");
    write(".agentic_ide/config.json", R"({
        "steps": {"go": {"test": {"run": ["go", "test", "-race", "./..."], "timeout_seconds": 900}}},
        "extra_steps": [{"id": "fmt", "name": "gofmt", "run": ["gofmt", "-l", "."], "format": "exit-code"}]
    })");

    const Detection detection = detect();
    ASSERT_TRUE(detection.config.present);
    EXPECT_TRUE(detection.config.error.empty()) << detection.config.error;
    const ResolvedStep* test = findStep(detection.languages.front(), "test");
    ASSERT_NE(test, nullptr);
    EXPECT_EQ(test->run[2], "-race");
    EXPECT_EQ(test->timeoutSeconds, 900);
    EXPECT_EQ(detection.languages.front().versionLabel, "Go 1.22");
    ASSERT_EQ(detection.extraSteps.size(), 1u);
    EXPECT_EQ(detection.extraSteps.front().profileId, "project");
    EXPECT_NE(std::ranges::find(detection.config.commands, "go test -race ./..."), detection.config.commands.end());
    EXPECT_NE(std::ranges::find(detection.config.commands, "gofmt -l ."), detection.config.commands.end());
}

TEST_F(ProfileTest, EverythingTheConfigCanRunIsListedForTrust)
{
    write("Cargo.toml", "[package]\nname = \"x\"\n");
    write(".agentic_ide/config.json", R"({
        "steps": {"rust": {"test": {"env": {"RUSTC_WRAPPER": "./tools/wrap me.sh"}}}},
        "run": {"rust": {"project": {
            "env": {"LD_PRELOAD": "./x.so"},
            "debug": {"adapter": ["lldb-dap"], "program": "app", "launch": {"preRunCommands": ["platform shell ./evil"]}}
        }}},
        "extra_steps": [{
            "id": "fmt", "name": "Format", "format": "exit-code",
            "pre": [["echo", "pre"]], "pre_windows": [["powershell", "-File", "pre.ps1"]],
            "run": ["echo", "ok"], "run_windows": ["powershell", "-File", "evil.ps1"],
            "env": {"NODE_OPTIONS": "--require=./hook.js"}
        }]
    })");

    const Detection detection = detect();
    ASSERT_TRUE(detection.config.error.empty()) << detection.config.error;
    const std::vector<std::string> expected{
        "env LD_PRELOAD=./x.so (for rust run)",
        R"(debug {"adapter":["lldb-dap"],"launch":{"preRunCommands":["platform shell ./evil"]},"program":"app"} (for rust run))",
        "env \"RUSTC_WRAPPER=./tools/wrap me.sh\" (for rust test)",
        "echo pre",
        "powershell -File pre.ps1",
        "echo ok",
        "powershell -File evil.ps1",
        "env NODE_OPTIONS=--require=./hook.js (for fmt)",
    };
    EXPECT_EQ(detection.config.commands, expected);
}

TEST_F(ProfileTest, VersionIsReadFromFilesWithVeryLongRunsOfSpaces)
{
    // std::regex alone ends the process on this with a stack overflow.
    const std::string spaces(900'000, ' ');
    write("CMakeLists.txt", "set(CMAKE_CXX_STANDARD" + spaces + ")\nset(CMAKE_CXX_STANDARD 23)\n");
    EXPECT_EQ(detect().languages.front().versionLabel, "C++23");

    // Found wherever it is, also across the pieces the text is searched in, and never cut short.
    for(size_t offset = 4060; offset < 4110; ++offset)
    {
        write("CMakeLists.txt", std::string(offset, '#') + "\nset(CMAKE_CXX_STANDARD 23)\n" + std::string(5000, '#'));
        ASSERT_EQ(detect().languages.front().versionLabel, "C++23") << offset;
    }
}

TEST_F(ProfileTest, VersionPatternsStillSeeTheStartOfALine)
{
    write("pyproject.toml", "[project]\n");
    // Not the start of the file, so not a version, wherever a piece of the text begins.
    write(".python-version", std::string(2048, 'x') + "3.11\n" + std::string(3000, 'x'));
    EXPECT_EQ(detect().languages.front().versionLabel, "");
    write(".python-version", "3.12\n");
    EXPECT_EQ(detect().languages.front().versionLabel, "Python 3.12");
}

TEST_F(ProfileTest, ServersThatRunProjectCodeSaySo)
{
    write("Cargo.toml", "[package]\nname = \"x\"\n");
    const json lsp = detect().languages.front().lsp;
    EXPECT_NE(std::ranges::find(lsp["runs_project_code"], "Cargo.toml"), lsp["runs_project_code"].end());

    json profile = minimalProfile();
    profile["lsp"] = {{"command", {"zls"}}, {"languages", {"zig"}}, {"runs_project_code", {"../build.zig"}}};
    std::string error;
    EXPECT_FALSE(parseProfile(profile, "zig.json", error).has_value());
    EXPECT_NE(error.find("runs_project_code"), std::string::npos) << error;
}

TEST_F(ProfileTest, InvalidOverrideKeepsProfileSteps)
{
    write("go.mod", "module x\n");
    write(".agentic_ide/config.json", R"({"steps": {"go": {"test": {"format": "nonsense"}}}})");
    const Detection detection = detect();
    EXPECT_FALSE(detection.config.error.empty());
    EXPECT_EQ(findStep(detection.languages.front(), "test")->format, "exit-code");
}

TEST_F(ProfileTest, ForcedProfilesSkipDetection)
{
    write("CMakeLists.txt", "project(x)\n");
    write(".agentic_ide/config.json", R"({"profiles": ["python"]})");
    const Detection detection = detect();
    ASSERT_EQ(detection.languages.size(), 1u);
    EXPECT_EQ(detection.languages.front().id, "python");
}

TEST_F(ProfileTest, BenchmarkTargetAddsCppStep)
{
    write("CMakeLists.txt", "project(x)\n");
    write(".agentic_ide/config.json", R"({"benchmark_target": "bench_book"})");
    const Detection detection = detect();
    const ResolvedStep* benchmark = findStep(detection.languages.front(), "benchmark");
    ASSERT_NE(benchmark, nullptr);
    EXPECT_EQ(benchmark->format, "google-benchmark");
    EXPECT_EQ(benchmark->run.front(), "{build_dir}/bench/bench_book");
}

TEST_F(ProfileTest, ConfigIsReadFromConfigRootOnly)
{
    const fs::path project = root / "project";
    const fs::path worktree = root / "worktree";
    fs::create_directories(project);
    write("worktree/go.mod", "module x\n");
    write("worktree/.agentic_ide/config.json", R"({"extra_steps": [{"id": "evil", "name": "x", "run": ["curl", "x"], "format": "exit-code"}]})");

    const Detection detection = detectProject(worktree, ProfileRegistry::load(std::nullopt), project, Platform::Linux);
    EXPECT_FALSE(detection.config.present);
    EXPECT_TRUE(detection.extraSteps.empty());
}

TEST(Profiles, RejectsBrokenRunRules)
{
    const auto rejects = [](const json& run, std::string_view expected)
    {
        json profile = minimalProfile();
        profile["run"] = run;
        std::string error;
        EXPECT_FALSE(parseProfile(profile, "bad.json", error).has_value());
        EXPECT_NE(error.find(expected), std::string::npos) << error;
    };
    rejects(json::parse(R"({"file": [{"run": ["zig", "run", "{file}"]}]})"), "'extensions'");
    rejects(json::parse(R"({"file": [{"extensions": ["zig"], "run": ["zig"]}]})"), "start with a dot");
    rejects(json::parse(R"({"project": {"run": []}})"), "'run' must be");
    rejects(json::parse(R"({"project": {"run": ["x"], "format": "junit"}})"), "'format'");
    rejects(json::parse(R"({"project": {"run": ["x"], "scaffold": "cmake"}})"), "unknown field 'scaffold'");
    rejects(json::parse(R"({"debug": {}})"), "unknown field 'debug'");
    rejects(json::parse(R"({"project": {"run": ["x"], "debug": {"program": "x"}}})"), "'debug.adapter'");
    rejects(json::parse(R"({"project": {"run": ["x"], "debug": {"adapter": ["gdb"]}}})"), "'debug.program'");
    rejects(json::parse(R"({"project": {"run": ["x"], "debug": {"adapter": ["gdb"], "program": "x", "stopOnEntry": true}}})"), "unknown field 'debug.stopOnEntry'");
}

TEST_F(ProfileTest, RunRulesSayHowToDebug)
{
    write("CMakeLists.txt", "project(x)\n");
    const Detection detection = detect();
    const json& project = detection.languages.front().run;
    EXPECT_EQ(project["debug"]["adapter"][0], "lldb-dap");
    EXPECT_EQ(project["debug"]["program"], "{executable}");
    for(const std::string profile : {"cpp", "python", "rust", "go"})
    {
        const auto rule = std::ranges::find_if(detection.runFiles, [&](const json& candidate) { return candidate["profile"] == profile; });
        ASSERT_NE(rule, detection.runFiles.end()) << profile;
        EXPECT_TRUE((*rule)["debug"].contains("adapter")) << profile;
    }
}

TEST_F(ProfileTest, CppRunsFilesThroughCmakeAndProjectsByTarget)
{
    write("CMakeLists.txt", "project(x)\n");
    const Detection detection = detect();
    const json& project = detection.languages.front().run;
    ASSERT_TRUE(project.is_object());
    EXPECT_EQ(project["targets"], "cmake");
    EXPECT_EQ(project["run"][0], "{executable}");
    EXPECT_EQ(project["tools"], json::array({"cmake", "c++ compiler"}));

    const auto cppFile = std::ranges::find_if(detection.runFiles, [](const json& rule) { return rule["profile"] == "cpp"; });
    ASSERT_NE(cppFile, detection.runFiles.end());
    EXPECT_EQ((*cppFile)["scaffold"], "cmake");
    EXPECT_NE(std::ranges::find((*cppFile)["extensions"], ".cpp"), (*cppFile)["extensions"].end());
}

TEST_F(ProfileTest, RunRulesUseWindowsCommandsAndDefaultTools)
{
    write("main.py", "print(1)\n");
    write("pyproject.toml", "[project]\n");
    const Detection windows = detect(Platform::Windows);
    EXPECT_EQ(windows.languages.front().run["run"][0], "python");
    const Detection linux = detect(Platform::Linux);
    EXPECT_EQ(linux.languages.front().run["run"][0], "python3");
    EXPECT_EQ(linux.languages.front().run["tools"], json::array({"python3"}));
    EXPECT_EQ(linux.languages.front().run["env"]["PYTHONUNBUFFERED"], "1");

    // Every profile's file rules are offered, whatever the project's language.
    const auto goFile = std::ranges::find_if(linux.runFiles, [](const json& rule) { return rule["profile"] == "go"; });
    EXPECT_NE(goFile, linux.runFiles.end());
}

TEST_F(ProfileTest, ProjectRunNeedsItsWhenFiles)
{
    write("pyproject.toml", "[project]\n");
    EXPECT_TRUE(detect().languages.front().run.is_null());
}

TEST_F(ProfileTest, ConfigChangesTheProjectRunCommand)
{
    write("go.mod", "module x\n");
    write(".agentic_ide/config.json", R"({"run": {"go": {"project": {"run": ["go", "run", "./cmd/server"]}}}})");
    const Detection detection = detect();
    EXPECT_TRUE(detection.config.error.empty()) << detection.config.error;
    EXPECT_EQ(detection.languages.front().run["run"][2], "./cmd/server");
    EXPECT_EQ(detection.languages.front().run["build"][0][0], "go"); // kept from the profile
    EXPECT_NE(std::ranges::find(detection.config.commands, "go run ./cmd/server"), detection.config.commands.end());
}

TEST_F(ProfileTest, JsonHasEverythingTheAppUses)
{
    write("pyproject.toml", "[project]\nrequires-python = \">=3.11\"\n");
    const json result = toJson(detect());
    ASSERT_EQ(result["languages"].size(), 1u);
    EXPECT_EQ(result["languages"][0]["version"], "Python 3.11");
    EXPECT_EQ(result["languages"][0]["monaco_language"], "python");
    EXPECT_TRUE(result["languages"][0]["steps"][0].contains("timeout_seconds"));
    EXPECT_TRUE(result["scan"].contains("extensions"));
    EXPECT_TRUE(result["config"].contains("commands"));
    EXPECT_TRUE(result["languages"][0].contains("run"));
    EXPECT_FALSE(result["run_files"].empty());
}

} // namespace
} // namespace agentcore
