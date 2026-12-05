#pragma once

#include "agentcore/pricing.hpp"

#include <nlohmann/json.hpp>

#include <mutex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace agentcore
{

// AGENTCORE_VERSION comes from CMakeLists.txt, which reads it from app/package.json.
inline constexpr std::string_view coreVersion = AGENTCORE_VERSION;

// Thrown by handlers for bad input; becomes {"error": {"message": ...}} in the response.
class ProtocolError : public std::runtime_error
{
public:
    using std::runtime_error::runtime_error;
};

// The sidecar protocol: one JSON object per line on stdin and stdout.
//   request:  {"id": 7, "method": "prompt.lint", "params": {...}}
//   response: {"id": 7, "result": {...}}  or  {"id": 7, "error": {"message": "..."}}
// Handlers are thread-safe, so the sidecar serves requests on a thread pool.
class CoreService
{
public:
    nlohmann::json handle(const nlohmann::json& request);
    nlohmann::json call(std::string_view method, const nlohmann::json& params);

    // Prices set by the app override the compiled-in defaults (prices change; releases lag).
    struct PricingOverride
    {
        std::string id;
        std::string displayName;
        double inputPerMillion = 0.0;
        double outputPerMillion = 0.0;
        uint64_t tierThresholdTokens = 0;
        double inputPerMillionAboveTier = 0.0;
        double outputPerMillionAboveTier = 0.0;
    };

    void setPricing(std::vector<PricingOverride> overrides);

    // Runs action with the pricing for modelId while the pricing table is locked.
    template <typename Action>
    auto withPricing(std::string_view modelId, Action&& action)
    {
        std::scoped_lock lock(pricingMutex);
        for(const PricingOverride& entry : pricingOverrides)
        {
            if(entry.id == modelId)
            {
                const ModelPricing pricing{entry.id, entry.displayName, entry.inputPerMillion, entry.outputPerMillion,
                    entry.tierThresholdTokens, entry.inputPerMillionAboveTier, entry.outputPerMillionAboveTier};
                return action(pricing);
            }
        }
        const ModelPricing* pricing = findDefaultPricing(modelId);
        if(pricing == nullptr)
            throw ProtocolError("No pricing for model: " + std::string(modelId));
        return action(*pricing);
    }

    nlohmann::json pricingList();

private:
    std::mutex pricingMutex;
    std::vector<PricingOverride> pricingOverrides;
};

} // namespace agentcore
