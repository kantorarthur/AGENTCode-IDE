#pragma once

#include <array>
#include <cstdint>
#include <string_view>

namespace agentcore
{

// Prices in USD per million tokens. Some models switch to a higher rate for the
// whole request once its prompt exceeds a threshold; tierThresholdTokens == 0 means flat pricing.
struct ModelPricing
{
    std::string_view id;
    std::string_view displayName;
    double inputPerMillion = 0.0;
    double outputPerMillion = 0.0;
    uint64_t tierThresholdTokens = 0;
    double inputPerMillionAboveTier = 0.0;
    double outputPerMillionAboveTier = 0.0;
};

// Verified on 2026-11-30 against https://platform.claude.com/docs/en/about-claude/pricing.
// The app can override these at runtime (core method "pricing.set") when prices change.
inline constexpr std::array<ModelPricing, 3> defaultPricing{{
    {"claude-opus-5-5", "Opus 5.5", 4.0, 20.0, 0, 0.0, 0.0},
    {"claude-sonnet-5-5", "Sonnet 5.5", 2.0, 10.0, 0, 0.0, 0.0},
    {"claude-haiku-5-5", "Haiku 5.5", 0.10, 0.50, 100'000, 0.50, 2.50},
}};

constexpr const ModelPricing* findDefaultPricing(std::string_view modelId) noexcept
{
    for(const ModelPricing& pricing : defaultPricing)
    {
        if(pricing.id == modelId)
            return &pricing;
    }
    return nullptr;
}

// largestPromptTokens decides the tier: the biggest single request in an agent run.
constexpr double costUsd(const ModelPricing& pricing, uint64_t inputTokens, uint64_t outputTokens, uint64_t largestPromptTokens) noexcept
{
    const bool aboveTier = pricing.tierThresholdTokens != 0 && largestPromptTokens > pricing.tierThresholdTokens;
    const double inputRate = aboveTier ? pricing.inputPerMillionAboveTier : pricing.inputPerMillion;
    const double outputRate = aboveTier ? pricing.outputPerMillionAboveTier : pricing.outputPerMillion;
    return (static_cast<double>(inputTokens) * inputRate + static_cast<double>(outputTokens) * outputRate) / 1'000'000.0;
}

constexpr bool hasDefaultPricing(std::string_view modelId) noexcept
{
    for(const ModelPricing& pricing : defaultPricing)
    {
        if(pricing.id == modelId)
            return true;
    }
    return false;
}

// Compared as bools: GCC's UBSan build rejects pointer comparisons in static_assert.
static_assert(hasDefaultPricing("claude-opus-5-5"));
static_assert(!hasDefaultPricing("gpt-unknown"));
static_assert(costUsd(defaultPricing[0], 1'000'000, 0, 1'000) == 4.0);
static_assert(costUsd(defaultPricing[2], 0, 1'000'000, 200'000) == 2.5);

} // namespace agentcore
