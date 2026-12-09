#include "agentcore/project_scan.hpp"
#include "agentcore/protocol.hpp"

#include <gtest/gtest.h>

#include <algorithm>
#include <filesystem>
#include <fstream>

namespace agentcore
{
namespace
{

using json = nlohmann::json;

TEST(Protocol, AnswersWithMatchingId)
{
    CoreService service;
    const json response = service.handle({{"id", 7}, {"method", "core.info"}});
    EXPECT_EQ(response["id"], 7);
    EXPECT_EQ(response["result"]["version"].get<std::string>(), coreVersion);
}

TEST(Protocol, ProjectPathsAreUtf8)
{
    // As the sidecar does: without it, Windows reads these names in its old code page.
    useUtf8Paths();
    const std::filesystem::path root = std::filesystem::temp_directory_path() / std::filesystem::path(u8"agentcore_ședințe_计划");
    std::filesystem::remove_all(root);
    std::filesystem::create_directories(root / std::filesystem::path(u8"țintă"));
    std::ofstream(root / "CMakeLists.txt") << "set(CMAKE_CXX_STANDARD 23)\n";
    std::ofstream(root / std::filesystem::path(u8"țintă") / std::filesystem::path(u8"mână.cpp")) << "int main()\n{\n}\n";

    const std::u8string utf8 = root.u8string();
    const std::string rootText(utf8.begin(), utf8.end());
    CoreService service;
    const json scan = service.call("project.scan", {{"root", rootText}});
    std::vector<std::string> paths;
    for(const json& file : scan["files"])
        paths.push_back(file["path"].get<std::string>());
    EXPECT_NE(std::ranges::find(paths, "țintă/mână.cpp"), paths.end()) << scan.dump();
    EXPECT_EQ(service.call("project.detect", {{"root", rootText}})["languages"][0]["version"], "C++23");
    std::filesystem::remove_all(root);
}

TEST(Protocol, ReportsErrors)
{
    CoreService service;
    EXPECT_TRUE(service.handle({{"id", 1}, {"method", "no.such"}}).contains("error"));
    EXPECT_TRUE(service.handle({{"id", 2}, {"method", "prompt.lint"}, {"params", json::object()}}).contains("error"));
    EXPECT_TRUE(service.handle({{"id", 3}, {"method", "forecast.run"}, {"params", {{"root", "."}, {"model", "unknown-model"}}}}).contains("error"));
}

TEST(Protocol, LintsPrompt)
{
    CoreService service;
    const json response = service.handle({{"id", 4}, {"method", "prompt.lint"}, {"params", {{"prompt", "make it faster"}, {"cxx_standard", "23"}}}});
    ASSERT_TRUE(response.contains("result")) << response.dump();
    EXPECT_EQ(response["result"]["task_kind"], "optimize");
    EXPECT_FALSE(response["result"]["issues"].empty());
}

TEST(Protocol, ForecastsModelsThatBringTheirPrices)
{
    CoreService service;
    const json params = {{"root", "/nonexistent"}, {"model", "openrouter/qwen/qwen3-coder"}, {"prompt_tokens", 1000}, {"task_kind", "general"},
        {"overhead_tokens", 11000}, {"prompt_cache", false}, {"pricing", {{"input_per_million", 0.30}, {"output_per_million", 1.0}}}};
    const json forecast = service.call("forecast.run", params);
    EXPECT_EQ(forecast["input_tokens_low"].get<uint64_t>(), 2u * 12'000 + 1'500u);
    EXPECT_NEAR(forecast["cost_low"].get<double>(), 25'500 * 0.30 / 1e6 + 2'000 * 1.0 / 1e6, 1e-12);
}

TEST(Protocol, PricingOverrideChangesForecast)
{
    CoreService service;
    const json params = {{"root", "/nonexistent"}, {"model", "claude-opus-5-5"}, {"prompt_tokens", 1000}, {"task_kind", "general"}};
    const double before = service.call("forecast.run", params)["cost_low"].get<double>();

    service.call("pricing.set", {{"models", json::array({{{"id", "claude-opus-5-5"}, {"input_per_million", 8.0}, {"output_per_million", 40.0}}})}});
    const double after = service.call("forecast.run", params)["cost_low"].get<double>();
    EXPECT_NEAR(after, before * 2.0, 1e-12);
    EXPECT_TRUE(service.pricingList()["models"][0]["overridden"].get<bool>());
}

} // namespace
TEST(Protocol, SkillCatalogShowsWhatAgentsRead)
{
    CoreService service;
    const json skills = service.call("skills.catalog", json::object())["skills"];
    const auto optimization = std::ranges::find_if(skills, [](const json& skill) { return skill["id"] == "full-optimizations"; });
    ASSERT_NE(optimization, skills.end());
    EXPECT_EQ((*optimization)["name"], "C++ optimization");
    EXPECT_EQ((*optimization)["only_for"], json::array({"cpp"}));
    const std::string content = (*optimization)["content"];
    EXPECT_TRUE(content.starts_with("---\nname: full-optimizations\ndescription: "));
    EXPECT_NE(content.find("# C++ optimization"), std::string::npos);
    EXPECT_FALSE((*optimization)["memory_line"].get<std::string>().empty());

    // Every built-in skill is written for C and C++.
    for(const json& skill : skills)
        EXPECT_EQ(skill["only_for"], json::array({"cpp"})) << skill["id"];
}

} // namespace agentcore
