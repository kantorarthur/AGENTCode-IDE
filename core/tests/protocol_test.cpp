#include "agentcore/protocol.hpp"

#include <gtest/gtest.h>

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
    EXPECT_EQ(response["result"]["version"], coreVersion);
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
} // namespace agentcore
