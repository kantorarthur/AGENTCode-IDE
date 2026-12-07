#include "agentcore/protocol.hpp"

#include "agentcore/benchmark_compare.hpp"
#include "agentcore/diagnostics.hpp"
#include "agentcore/forecast.hpp"
#include "agentcore/profiles.hpp"
#include "agentcore/project_scan.hpp"
#include "agentcore/prompt_lint.hpp"
#include "agentcore/reports.hpp"
#include "agentcore/skills.hpp"
#include "agentcore/text_scan.hpp"

#include <algorithm>
#include <array>
#include <optional>
#include <thread>

namespace agentcore
{

namespace
{

using json = nlohmann::json;
using Handler = json (*)(CoreService&, const json&);

constexpr size_t maximumDiagnosticsReturned = 500;

std::string requireString(const json& params, std::string_view key)
{
    const auto found = params.find(key);
    if(found == params.end() || !found->is_string())
        throw ProtocolError("Missing string parameter: " + std::string(key));
    return found->get<std::string>();
}

std::vector<std::string> stringList(const json& params, std::string_view key)
{
    std::vector<std::string> values;
    const auto found = params.find(key);
    if(found == params.end() || !found->is_array())
        return values;
    values.reserve(found->size());
    for(const json& value : *found)
    {
        if(value.is_string())
            values.push_back(value.get<std::string>());
    }
    return values;
}

std::filesystem::path runLogPath(const std::string& root)
{
    return std::filesystem::path(root) / ".agentic_ide" / "runs.jsonl";
}

constexpr std::string_view levelName(DiagnosticLevel level) noexcept
{
    switch(level)
    {
    case DiagnosticLevel::Error:
        return "error";
    case DiagnosticLevel::Warning:
        return "warning";
    case DiagnosticLevel::Note:
        break;
    }
    return "note";
}

json coreInfo(CoreService&, const json&)
{
    return {
        {"version", coreVersion},
        {"scan_backend", activeScanBackend() == ScanBackend::Avx2 ? "avx2" : "scalar"},
        {"hardware_threads", std::thread::hardware_concurrency()},
    };
}

std::optional<std::filesystem::path> optionalPath(const json& params, std::string_view key)
{
    const std::string value = params.value(std::string(key), "");
    if(value.empty())
        return std::nullopt;
    return std::filesystem::path(value);
}

Platform platformFrom(const json& params)
{
    const std::string name = params.value("platform", "");
    if(name.empty())
        return currentPlatform();
    if(name == "windows")
        return Platform::Windows;
    if(name == "macos")
        return Platform::MacOs;
    if(name == "linux")
        return Platform::Linux;
    throw ProtocolError("Unknown platform: " + name);
}

// params: root, config_root (defaults to root), profiles_dir (user profiles), platform (tests only).
Detection detectFromParams(const json& params)
{
    const std::filesystem::path root = requireString(params, "root");
    std::optional<std::filesystem::path> configRoot = optionalPath(params, "config_root").value_or(root);
    if(params.value("ignore_config", false))
        configRoot.reset();
    const ProfileRegistry registry = ProfileRegistry::load(optionalPath(params, "profiles_dir"));
    return detectProject(root, registry, configRoot, platformFrom(params));
}

json projectDetect(CoreService&, const json& params)
{
    return toJson(detectFromParams(params));
}

json profilesBuiltin(CoreService&, const json& params)
{
    const std::string id = requireString(params, "id");
    const std::optional<std::string_view> text = builtinProfileText(id);
    if(!text)
        throw std::invalid_argument("No built-in profile has the id " + id);
    return {{"text", std::string(*text)}};
}

json profilesCheck(CoreService&, const json& params)
{
    std::string error;
    checkProfileText(requireString(params, "text"), params.value("name", std::string("profile.json")), error);
    return {{"error", error}};
}

json profilesList(CoreService&, const json& params)
{
    const ProfileRegistry registry = ProfileRegistry::load(optionalPath(params, "profiles_dir"));
    json profiles = json::array();
    for(const Profile& profile : registry.profiles())
    {
        profiles.push_back({
            {"id", profile.id},
            {"name", profile.name},
            {"source", profile.source},
            {"extensions", profile.extensions},
            {"monaco_language", profile.monacoLanguage},
        });
    }
    return {{"profiles", std::move(profiles)}, {"errors", registry.errors()}};
}

json reportParse(CoreService&, const json& params)
{
    return parseReport(requireString(params, "format"), requireString(params, "text"), params.value("root", ""));
}

json projectScan(CoreService&, const json& params)
{
    const Detection detection = detectFromParams(params);
    ScanOptions options;
    options.threadCount = params.value("threads", size_t{0});
    options.extensions = detection.scanExtensions;
    options.fileNames = detection.scanFileNames;
    options.ignoreDirs = detection.scanIgnoreDirs;
    const ProjectScan scan = scanProject(requireString(params, "root"), options);

    json languages = json::array();
    for(const DetectedLanguage& language : detection.languages)
        languages.push_back({{"id", language.id}, {"name", language.name}, {"directory", language.directory}, {"version", language.versionLabel}});
    const std::string cxxStandard = scan.toolchain.cxxStandard.empty() ? cxxStandardOf(detection) : scan.toolchain.cxxStandard;

    json files = json::array();
    for(const ProjectFile& file : scan.files)
        files.push_back({{"path", file.relativePath}, {"bytes", file.bytes}, {"tokens", file.estimatedTokens}, {"counted", file.counted}});

    return {
        {"files", std::move(files)},
        {"total_bytes", scan.total.bytes},
        {"total_lines", scan.total.lines},
        {"estimated_tokens", scan.estimatedTokens},
        {"skipped_files", scan.skippedFiles},
        {"languages", std::move(languages)},
        {"extensions", detection.scanExtensions},
        {"toolchain",
            {
                {"project_name", scan.toolchain.projectName},
                {"cxx_standard", cxxStandard},
                {"uses_cmake", scan.toolchain.usesCmake},
                {"has_compile_commands", scan.toolchain.hasCompileCommands},
                {"has_clang_format", scan.toolchain.hasClangFormat},
                {"has_claude_md", scan.toolchain.hasClaudeMd},
            }},
    };
}

json tokensEstimate(CoreService&, const json& params)
{
    const std::string text = requireString(params, "text");
    const TextStats stats = scanTextParallel(text);
    return {{"tokens", estimateTokens(stats)}, {"bytes", stats.bytes}, {"lines", stats.lines}};
}

json promptLint(CoreService&, const json& params)
{
    const std::string prompt = requireString(params, "prompt");
    LintContext context;
    context.cxxStandard = params.value("cxx_standard", "");
    context.languages = stringList(params, "languages");
    context.extensions = stringList(params, "extensions");
    context.knownFiles = stringList(params, "known_files");

    json issues = json::array();
    for(const LintIssue& issue : lintPrompt(prompt, context))
    {
        issues.push_back({
            {"rule", issue.ruleId},
            {"severity", issue.severity == LintSeverity::Warning ? "warning" : "info"},
            {"message", issue.message},
            {"suggestion", issue.suggestion},
        });
    }
    return {{"task_kind", toString(classifyTask(prompt))}, {"issues", std::move(issues)}};
}

json forecastRunHandler(CoreService& service, const json& params)
{
    const std::string root = requireString(params, "root");
    const std::string model = requireString(params, "model");
    const uint64_t promptTokens = params.value("prompt_tokens", uint64_t{0});
    const TaskKind kind = params.contains("prompt") ? classifyTask(requireString(params, "prompt")) : taskKindFromString(params.value("task_kind", "general"));

    // The agent's own share of every request, and whether its provider caches context; models
    // without a price list here (OpenCode's) bring their prices along.
    AgentProfile profile;
    profile.overheadTokens = params.value("overhead_tokens", claudeCodeOverheadTokens);
    profile.promptCache = params.value("prompt_cache", true);

    const RunLog log = RunLog::load(runLogPath(root));
    const auto forecastWith = [&](const ModelPricing& pricing) { return forecastRun(log, pricing, kind, promptTokens, profile); };
    Forecast forecast;
    if(params.contains("pricing"))
    {
        const json& given = params["pricing"];
        const ModelPricing pricing{model, model, given.value("input_per_million", 0.0), given.value("output_per_million", 0.0)};
        forecast = forecastWith(pricing);
    }
    else
        forecast = service.withPricing(model, forecastWith);

    return {
        {"model", model},
        {"task_kind", toString(kind)},
        {"prompt_tokens", forecast.promptTokens},
        {"input_tokens_low", forecast.inputTokensLow},
        {"input_tokens_high", forecast.inputTokensHigh},
        {"output_tokens_low", forecast.outputTokensLow},
        {"output_tokens_high", forecast.outputTokensHigh},
        {"cost_low", forecast.costLow},
        {"cost_high", forecast.costHigh},
        {"sample_count", forecast.sampleCount},
        {"from_history", forecast.fromHistory},
    };
}

json runsRecord(CoreService&, const json& params)
{
    const std::string root = requireString(params, "root");
    const json& run = params.at("run");

    RunRecord record;
    record.model = run.value("model", "");
    record.taskKind = run.contains("prompt") ? classifyTask(run["prompt"].get<std::string>()) : taskKindFromString(run.value("task_kind", "general"));
    record.promptTokens = run.value("prompt_tokens", uint64_t{0});
    record.inputTokens = run.value("input_tokens", uint64_t{0});
    record.outputTokens = run.value("output_tokens", uint64_t{0});
    record.turns = run.value("turns", uint32_t{0});
    record.costUsd = run.value("cost_usd", 0.0);
    record.success = run.value("success", false);

    if(!RunLog::append(runLogPath(root), record))
        throw ProtocolError("Cannot write the run log in " + root);
    return {{"recorded", true}};
}

json pricingListHandler(CoreService& service, const json&)
{
    return service.pricingList();
}

json pricingSet(CoreService& service, const json& params)
{
    std::vector<CoreService::PricingOverride> overrides;
    for(const json& entry : params.at("models"))
    {
        CoreService::PricingOverride pricing;
        pricing.id = entry.at("id").get<std::string>();
        pricing.displayName = entry.value("name", pricing.id);
        pricing.inputPerMillion = entry.at("input_per_million").get<double>();
        pricing.outputPerMillion = entry.at("output_per_million").get<double>();
        pricing.tierThresholdTokens = entry.value("tier_threshold_tokens", uint64_t{0});
        pricing.inputPerMillionAboveTier = entry.value("input_per_million_above_tier", 0.0);
        pricing.outputPerMillionAboveTier = entry.value("output_per_million_above_tier", 0.0);
        overrides.push_back(std::move(pricing));
    }
    const size_t count = overrides.size();
    service.setPricing(std::move(overrides));
    return {{"models", count}};
}

json buildParse(CoreService&, const json& params)
{
    const BuildReport report = parseCompilerOutput(requireString(params, "log"));
    json diagnostics = json::array();
    for(size_t index = 0; index < report.diagnostics.size() && index < maximumDiagnosticsReturned; ++index)
    {
        const Diagnostic& diagnostic = report.diagnostics[index];
        diagnostics.push_back({
            {"file", diagnostic.file},
            {"line", diagnostic.line},
            {"column", diagnostic.column},
            {"level", levelName(diagnostic.level)},
            {"message", diagnostic.message},
            {"flag", diagnostic.flag},
        });
    }
    return {{"errors", report.errors}, {"warnings", report.warnings}, {"diagnostics", std::move(diagnostics)}};
}

json sanitizersParse(CoreService&, const json& params)
{
    const SanitizerReport report = parseSanitizerOutput(requireString(params, "log"));
    return {{"reports", report.reportCount}, {"first_kind", report.firstKind}, {"first_summary", report.firstSummary}};
}

json testsParse(CoreService&, const json& params)
{
    const TestReport report = parseCtestOutput(requireString(params, "log"));
    return {{"found", report.found}, {"passed", report.passed}, {"failed", report.failed}, {"total", report.total}, {"failed_tests", report.failedTests}};
}

json benchCompare(CoreService&, const json& params)
{
    const std::optional<BenchmarkComparison> comparison = compareBenchmarks(requireString(params, "baseline"), requireString(params, "current"));
    if(!comparison)
        throw ProtocolError("Benchmark output is not valid Google Benchmark JSON");

    json deltas = json::array();
    for(const BenchmarkDelta& delta : comparison->deltas)
    {
        deltas.push_back({
            {"name", delta.name},
            {"baseline_ns", delta.baselineNanoseconds},
            {"current_ns", delta.currentNanoseconds},
            {"speedup_percent", delta.speedupPercent},
        });
    }
    return {{"deltas", std::move(deltas)}, {"missing", comparison->missingInCurrent}, {"geomean_speedup_percent", comparison->geometricMeanSpeedupPercent}};
}

json skillsCatalog(CoreService&, const json&)
{
    json skills = json::array();
    for(const SkillTemplate& skill : skillCatalog)
    {
        json onlyFor = json::array();
        if(!skill.onlyFor.empty())
            onlyFor.push_back(skill.onlyFor);
        // content: exactly the SKILL.md the agents read; memory_line: the line in CLAUDE.md and AGENTS.md.
        skills.push_back({
            {"id", skill.id},
            {"name", skill.name},
            {"summary", skill.summary},
            {"content", renderSkillFile(skill)},
            {"memory_line", skill.memoryLine},
            {"only_for", std::move(onlyFor)},
        });
    }
    return {{"skills", std::move(skills)}};
}

json skillsInstalled(CoreService&, const json& params)
{
    return {{"installed", installedSkills(requireString(params, "root"))}};
}

json skillsApply(CoreService&, const json& params)
{
    ProjectFacts facts;
    facts.cxxStandard = params.value("cxx_standard", "");
    facts.compiler = params.value("compiler", "");

    std::string error;
    const std::optional<SkillApplyResult> result = applySkills(requireString(params, "root"), stringList(params, "enabled"), facts, error);
    if(!result)
        throw ProtocolError(error);

    return {
        {"written", result->writtenFiles},
        {"removed", result->removedFiles},
        {"kept_modified", result->keptModifiedFiles},
        {"claude_md_changed", result->claudeMdChanged},
        {"agents_md_changed", result->agentsMdChanged},
    };
}

struct Method
{
    std::string_view name;
    Handler handler;
};

constexpr std::array<Method, 20> methods{{
    {"core.info", coreInfo},
    {"project.scan", projectScan},
    {"project.detect", projectDetect},
    {"profiles.list", profilesList},
    {"profiles.builtin", profilesBuiltin},
    {"profiles.check", profilesCheck},
    {"tokens.estimate", tokensEstimate},
    {"prompt.lint", promptLint},
    {"forecast.run", forecastRunHandler},
    {"runs.record", runsRecord},
    {"pricing.list", pricingListHandler},
    {"pricing.set", pricingSet},
    {"build.parse", buildParse},
    {"sanitizers.parse", sanitizersParse},
    {"tests.parse", testsParse},
    {"report.parse", reportParse},
    {"bench.compare", benchCompare},
    {"skills.catalog", skillsCatalog},
    {"skills.installed", skillsInstalled},
    {"skills.apply", skillsApply},
}};

} // namespace

nlohmann::json CoreService::call(std::string_view method, const nlohmann::json& params)
{
    for(const Method& entry : methods)
    {
        if(entry.name == method)
            return entry.handler(*this, params.is_object() ? params : json::object());
    }
    throw ProtocolError("Unknown method: " + std::string(method));
}

nlohmann::json CoreService::handle(const nlohmann::json& request)
{
    json response = {{"id", request.value("id", json())}};
    try
    {
        response["result"] = call(requireString(request, "method"), request.value("params", json::object()));
    }
    catch(const json::exception& error)
    {
        response["error"] = {{"message", std::string("Invalid parameters: ") + error.what()}};
    }
    catch(const std::exception& error)
    {
        response["error"] = {{"message", error.what()}};
    }
    return response;
}

void CoreService::setPricing(std::vector<PricingOverride> overrides)
{
    std::scoped_lock lock(pricingMutex);
    pricingOverrides = std::move(overrides);
}

nlohmann::json CoreService::pricingList()
{
    std::scoped_lock lock(pricingMutex);
    json models = json::array();
    const auto add = [&models](std::string_view id, std::string_view name, double input, double output, uint64_t tier, double inputAbove, double outputAbove, bool overridden)
    {
        models.push_back({
            {"id", id},
            {"name", name},
            {"input_per_million", input},
            {"output_per_million", output},
            {"tier_threshold_tokens", tier},
            {"input_per_million_above_tier", inputAbove},
            {"output_per_million_above_tier", outputAbove},
            {"overridden", overridden},
        });
    };

    for(const PricingOverride& entry : pricingOverrides)
        add(entry.id, entry.displayName, entry.inputPerMillion, entry.outputPerMillion, entry.tierThresholdTokens, entry.inputPerMillionAboveTier, entry.outputPerMillionAboveTier, true);

    for(const ModelPricing& pricing : defaultPricing)
    {
        const bool overridden = std::ranges::any_of(pricingOverrides, [&pricing](const PricingOverride& entry) { return entry.id == pricing.id; });
        if(!overridden)
            add(pricing.id, pricing.displayName, pricing.inputPerMillion, pricing.outputPerMillion, pricing.tierThresholdTokens, pricing.inputPerMillionAboveTier, pricing.outputPerMillionAboveTier, false);
    }
    return {{"models", std::move(models)}};
}

} // namespace agentcore
