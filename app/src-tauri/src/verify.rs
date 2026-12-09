//! Automatic verification after an agent finishes. The steps come from the language profiles
//! the core detects (core/profiles/*.json, see docs/profiles.md), so this file knows no language:
//! it fills in placeholders, runs commands, and turns their reports into pass / warn / fail.
//! Report formats are read by the C++ core.

use crate::core_bridge::CoreBridge;
use crate::git;
use crate::process::{self, Output};
use crate::toolchain;
use crate::trust::{self, TrustStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

const LOG_TAIL_BYTES: usize = 4000;

/// One step as the core resolved it (see toJson(ResolvedStep) in core/src/profiles.cpp).
#[derive(Deserialize, Clone, Debug)]
pub struct PlannedStep {
    #[serde(rename = "profile")]
    pub profile_id: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub caption: String,
    #[serde(default)]
    pub pre: Vec<Vec<String>>,
    pub run: Vec<String>,
    pub format: String,
    #[serde(default = "default_report")]
    pub report: String,
    #[serde(default)]
    pub needs: Vec<String>,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub files_extensions: Vec<String>,
    #[serde(default)]
    pub optional: bool,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub directory: String,
    /// "Rust · backend": which language instance the step belongs to. Filled in by plan_from_detection.
    #[serde(skip)]
    pub group: String,
}

fn default_report() -> String {
    "stdout".to_string()
}

fn default_timeout() -> u64 {
    600
}

impl PlannedStep {
    /// Unique within a plan: the same profile can appear in several folders.
    pub fn key(&self) -> String {
        format!("{}:{}:{}", self.profile_id, self.directory, self.id)
    }

    fn key_of(&self, id: &str) -> String {
        format!("{}:{}:{}", self.profile_id, self.directory, id)
    }

    /// Folder name for build output and reports, unique per language instance.
    fn slug(&self) -> String {
        let directory: String = self
            .directory
            .chars()
            .map(|character| if character.is_ascii_alphanumeric() { character } else { '_' })
            .collect();
        if directory.is_empty() {
            self.profile_id.clone()
        } else {
            format!("{}-{directory}", self.profile_id)
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StepResult {
    pub key: String,
    pub group: String,
    pub name: String,
    pub status: String, // pass | warn | fail | skipped | missing
    pub summary: String,
    pub detail: Value,
}

impl StepResult {
    fn new(step: &PlannedStep, status: &str, summary: impl Into<String>, detail: Value) -> Self {
        Self {
            key: step.key(),
            group: step.group.clone(),
            name: step.name.clone(),
            status: status.to_string(),
            summary: summary.into(),
            detail,
        }
    }

    fn allows_dependents(&self) -> bool {
        self.status == "pass" || self.status == "warn"
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlanEntry {
    pub key: String,
    pub group: String,
    pub name: String,
    pub caption: String,
    pub optional: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PlanEvent {
    tab_id: String,
    steps: Vec<PlanEntry>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    tab_id: String,
    step: StepResult,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrustRequest {
    pub hash: String,
    pub commands: Vec<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOutcome {
    /// Set when the project config defines commands the user has not trusted yet: nothing ran.
    pub needs_trust: Option<TrustRequest>,
    pub steps: Vec<StepResult>,
    /// Problems with .agentic_ide/config.json or user profiles, shown above the results.
    pub warnings: Vec<String>,
}

/// Everything a step needs to run, shared by the steps of one verification.
pub struct RunContext {
    pub core: Arc<CoreBridge>,
    pub root: PathBuf,
    pub worktree: PathBuf,
    /// .agentic_ide/builds/<tab>: outside the worktree, so build output never shows up as agent changes.
    pub builds: PathBuf,
    /// Changed files in the worktree (relative, '/' separated, deleted files left out).
    pub changed_files: Vec<String>,
    pub cancel: watch::Receiver<bool>,
}

/// Turns the core's project.detect answer into an ordered plan.
pub fn plan_from_detection(detection: &Value) -> Result<Vec<PlannedStep>, String> {
    let mut plan = Vec::new();
    for language in detection["languages"].as_array().into_iter().flatten() {
        let name = language["name"].as_str().unwrap_or("Project");
        let directory = language["directory"].as_str().unwrap_or("");
        let group = if directory.is_empty() { name.to_string() } else { format!("{name} · {directory}") };
        for step in language["steps"].as_array().into_iter().flatten() {
            let mut planned: PlannedStep = serde_json::from_value(step.clone()).map_err(|error| format!("Invalid step from agentcore: {error}"))?;
            planned.group = group.clone();
            plan.push(planned);
        }
    }
    for step in detection["extra_steps"].as_array().into_iter().flatten() {
        let mut planned: PlannedStep = serde_json::from_value(step.clone()).map_err(|error| format!("Invalid step from agentcore: {error}"))?;
        planned.group = "Project".to_string();
        plan.push(planned);
    }
    Ok(plan)
}

fn tail(text: &str, bytes: usize) -> String {
    let start = text.len().saturating_sub(bytes);
    let start = (start..text.len()).find(|&index| text.is_char_boundary(index)).unwrap_or(text.len());
    text[start..].to_string()
}

struct Placeholders {
    root: PathBuf,
    build_dir: PathBuf,
    report: PathBuf,
}

impl Placeholders {
    fn apply(&self, argument: &str) -> String {
        argument
            .replace("{root}", &self.root.to_string_lossy())
            .replace("{build_dir}", &self.build_dir.to_string_lossy())
            .replace("{report}", &self.report.to_string_lossy())
    }
}

fn report_extension(format: &str) -> &'static str {
    match format {
        "junit" => "xml",
        "sarif" => "sarif",
        _ => "txt",
    }
}

fn placeholders(step: &PlannedStep, source_root: &Path, builds: &Path) -> Placeholders {
    Placeholders {
        root: source_root.join(&step.directory),
        build_dir: builds.join(step.slug()),
        report: builds
            .join("reports")
            .join(format!("{}-{}.{}", step.slug(), step.id, report_extension(&step.format))),
    }
}

/// Changed files inside the step's folder with the step's extensions, relative to that folder.
fn files_for(step: &PlannedStep, changed: &[String]) -> Vec<String> {
    let prefix = if step.directory.is_empty() { String::new() } else { format!("{}/", step.directory) };
    changed
        .iter()
        .filter_map(|path| path.strip_prefix(prefix.as_str()))
        .filter(|path| step.files_extensions.is_empty() || step.files_extensions.iter().any(|extension| path.ends_with(extension.as_str())))
        .map(str::to_string)
        .collect()
}

fn expand(arguments: &[String], values: &Placeholders, files: &[String]) -> Vec<String> {
    let mut expanded = Vec::with_capacity(arguments.len() + files.len());
    for argument in arguments {
        if argument == "{files}" {
            expanded.extend(files.iter().cloned());
        } else {
            expanded.push(values.apply(argument));
        }
    }
    expanded
}

fn executable_name(name: &str) -> String {
    if cfg!(windows) && !name.ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Multi-config generators (Visual Studio, Xcode) put binaries in Release/ or Debug/ below the
/// folder a profile names, so a missing build output is searched for below its folder.
fn find_below(directory: &Path, file_name: &str) -> Option<PathBuf> {
    let mut stack = vec![directory.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if path.file_name().is_some_and(|name| name != "CMakeFiles" && name != "_deps") {
                    stack.push(path);
                }
            } else if path.file_name().is_some_and(|name| name == file_name) {
                return Some(path);
            }
        }
    }
    None
}

/// A program is a tool on PATH ("cargo") or a path ("./gradlew", "{build_dir}/bench/x").
pub(crate) fn resolve_program(program: &str, directory: &Path) -> Option<PathBuf> {
    if !program.contains('/') && !program.contains('\\') {
        return toolchain::find_tool(program);
    }
    let path = if Path::new(program).is_absolute() { PathBuf::from(program) } else { directory.join(program) };
    if path.is_file() {
        return Some(path);
    }
    let with_extension = path.with_file_name(executable_name(&path.file_name()?.to_string_lossy()));
    if with_extension.is_file() {
        return Some(with_extension);
    }
    find_below(path.parent()?, &with_extension.file_name()?.to_string_lossy())
}

async fn run_command(arguments: &[String], directory: &Path, env: &HashMap<String, String>) -> Result<Output, String> {
    let program = arguments.first().ok_or("Empty command")?;
    let resolved = resolve_program(program, directory).ok_or_else(|| format!("{program} was not found"))?;
    let mut command = process::command(&resolved.to_string_lossy(), directory);
    command.args(&arguments[1..]).envs(env);
    let output = process::output_of_tree(command)
        .await
        .map_err(|error| format!("Cannot run {program}: {error}"))?;
    Ok(Output {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

enum Execution {
    PreFailed { command: String, output: Output },
    Ran { output: Output, report: Option<String> },
}

/// Runs pre commands and the step command in source_root (the worktree or the baseline).
async fn execute(step: &PlannedStep, source_root: &Path, builds: &Path, files: &[String]) -> Result<Execution, String> {
    match prepare(step, source_root, builds, files).await? {
        Some(failed) => Ok(failed),
        None => run_prepared(step, source_root, builds, files).await,
    }
}

/// The step's pre commands, such as building; what failed, if one did.
async fn prepare(step: &PlannedStep, source_root: &Path, builds: &Path, files: &[String]) -> Result<Option<Execution>, String> {
    let values = placeholders(step, source_root, builds);
    tokio::fs::create_dir_all(&values.build_dir).await.map_err(|error| error.to_string())?;
    if step.report == "file" {
        if let Some(parent) = values.report.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|error| error.to_string())?;
        }
        // A report from an earlier run must never be read as this run's result.
        let _ = tokio::fs::remove_file(&values.report).await;
    }

    for command in &step.pre {
        let arguments = expand(command, &values, files);
        let output = run_command(&arguments, &values.root, &step.env).await?;
        if !output.success {
            return Ok(Some(Execution::PreFailed { command: arguments.join(" "), output }));
        }
    }
    Ok(None)
}

async fn run_prepared(step: &PlannedStep, source_root: &Path, builds: &Path, files: &[String]) -> Result<Execution, String> {
    let values = placeholders(step, source_root, builds);
    let arguments = expand(&step.run, &values, files);
    let output = run_command(&arguments, &values.root, &step.env).await?;
    let report = if step.report == "file" { tokio::fs::read_to_string(&values.report).await.ok() } else { None };
    Ok(Execution::Ran { output, report })
}

fn count(value: &Value, key: &str) -> u64 {
    value[key].as_u64().unwrap_or(0)
}

fn plural(number: u64, word: &str) -> String {
    if number == 1 {
        format!("1 {word}")
    } else {
        format!("{number} {word}s")
    }
}

/// The status rules, by report kind. Optional steps are advisory: they warn instead of failing.
async fn evaluate(core: &CoreBridge, step: &PlannedStep, root: &Path, output: &Output, report_file: Option<String>) -> Result<StepResult, String> {
    let log = output.combined();
    let failed_detail = || json!({ "log_tail": tail(&log, LOG_TAIL_BYTES) });

    let result = match step.format.as_str() {
        "exit-code" => {
            if output.success {
                StepResult::new(step, "pass", "pass", Value::Null)
            } else {
                StepResult::new(step, "fail", "failed", failed_detail())
            }
        }
        format => {
            let text = match &report_file {
                Some(text) => text.clone(),
                None if step.report == "file" => String::new(),
                None => log.clone(),
            };
            let mut report = core
                .call("report.parse", json!({ "format": format, "text": text, "root": root }))
                .await?;
            match report["kind"].as_str().unwrap_or("invalid") {
                "diagnostics" => {
                    let errors = count(&report, "errors");
                    let warnings = count(&report, "warnings");
                    if !output.success {
                        // The diagnostics explain the failure; the raw log only helps when none were found.
                        if errors + warnings == 0 {
                            report["log_tail"] = json!(tail(&log, LOG_TAIL_BYTES));
                        }
                        let summary = if errors > 0 { plural(errors, "error") } else if warnings > 0 { plural(warnings, "warning") } else { "failed".to_string() };
                        StepResult::new(step, "fail", summary, report)
                    } else if errors + warnings > 0 {
                        StepResult::new(step, "warn", plural(errors + warnings, "warning"), report)
                    } else {
                        StepResult::new(step, "pass", "pass", report)
                    }
                }
                "tests" => {
                    let total = count(&report, "total");
                    let failed = count(&report, "failed");
                    let passed = count(&report, "passed");
                    if failed > 0 {
                        report["log_tail"] = json!(tail(&log, LOG_TAIL_BYTES));
                        StepResult::new(step, "fail", format!("{passed} / {}", total - count(&report, "skipped")), report)
                    } else if !output.success {
                        report["log_tail"] = json!(tail(&log, LOG_TAIL_BYTES));
                        let summary = if total == 0 { "no tests ran".to_string() } else { "test run failed".to_string() };
                        StepResult::new(step, "fail", summary, report)
                    } else if total == 0 {
                        StepResult::new(step, "skipped", "no tests found", report)
                    } else {
                        StepResult::new(step, "pass", format!("{passed} / {passed}"), report)
                    }
                }
                "sanitizers" => {
                    if count(&report, "reports") > 0 {
                        let kind = report["first_kind"].as_str().unwrap_or("error").to_string();
                        StepResult::new(step, "fail", kind, report)
                    } else if !output.success {
                        StepResult::new(step, "fail", "tests failed", failed_detail())
                    } else {
                        StepResult::new(step, "pass", "pass", report)
                    }
                }
                _ => {
                    if output.success {
                        StepResult::new(step, "pass", "pass", report)
                    } else {
                        let mut detail = failed_detail();
                        detail["message"] = report["message"].clone();
                        StepResult::new(step, "fail", "failed", detail)
                    }
                }
            }
        }
    };

    if step.optional && result.status == "fail" {
        return Ok(StepResult { status: "warn".to_string(), ..result });
    }
    Ok(result)
}

async fn benchmark(context: &RunContext, step: &PlannedStep) -> Result<StepResult, String> {
    let baseline_tree = git::baseline_worktree(&context.root).await?;
    let baseline_builds = git::data_directory(&context.root).join("builds").join("_baseline");
    // Both build at the same time; they are measured one after the other, or each would slow the other down.
    let (baseline, current) = tokio::join!(
        prepare(step, &baseline_tree, &baseline_builds, &[]),
        prepare(step, &context.worktree, &context.builds, &[])
    );
    let baseline = match baseline {
        Ok(None) => run_prepared(step, &baseline_tree, &baseline_builds, &[]).await,
        Ok(Some(failed)) => Ok(failed),
        Err(error) => Err(error),
    };
    let current = match current {
        Ok(None) => run_prepared(step, &context.worktree, &context.builds, &[]).await,
        Ok(Some(failed)) => Ok(failed),
        Err(error) => Err(error),
    };
    let output_of = |execution: Result<Execution, String>, which: &str| match execution {
        Ok(Execution::Ran { output, .. }) if output.success => Ok(output.stdout),
        Ok(Execution::Ran { output, .. }) => Err(format!("{which} run failed: {}", tail(&output.stderr, 500))),
        Ok(Execution::PreFailed { command, output }) => Err(format!("{which}: {command} failed: {}", tail(&output.combined(), 500))),
        Err(error) => Err(format!("{which}: {error}")),
    };
    let (baseline, current) = match (output_of(baseline, "baseline"), output_of(current, "current")) {
        (Ok(baseline), Ok(current)) => (baseline, current),
        (Err(error), _) | (_, Err(error)) => return Ok(StepResult::new(step, "fail", "benchmark failed", json!({ "message": error }))),
    };
    let comparison = context.core.call("bench.compare", json!({ "baseline": baseline, "current": current })).await?;
    let speedup = comparison["geomean_speedup_percent"].as_f64().unwrap_or(0.0);
    let status = if speedup >= 0.0 { "pass" } else { "warn" };
    Ok(StepResult::new(step, status, format!("{speedup:+.1}%"), comparison))
}

fn missing_tool(step: &PlannedStep) -> Option<String> {
    step.tools.iter().find(|tool| toolchain::find_tool(tool).is_none()).cloned()
}

async fn run_step(context: &RunContext, step: &PlannedStep) -> StepResult {
    if let Some(tool) = missing_tool(step) {
        let detail = json!({ "missing_tool": tool, "hint": toolchain::install_hint(&tool) });
        return if step.optional {
            StepResult::new(step, "skipped", format!("{tool} not installed"), detail)
        } else {
            StepResult::new(step, "missing", format!("{tool} not found"), detail)
        };
    }

    let uses_files = step.run.iter().chain(step.pre.iter().flatten()).any(|argument| argument == "{files}");
    let files = files_for(step, &context.changed_files);
    if uses_files && files.is_empty() {
        return StepResult::new(step, "skipped", "no changed files", Value::Null);
    }

    let body = async {
        if step.format == "google-benchmark" {
            return benchmark(context, step).await;
        }
        let root = context.worktree.join(&step.directory);
        match execute(step, &context.worktree, &context.builds, &files).await? {
            Execution::PreFailed { command, output } => {
                let mut report = context.core.call("report.parse", json!({ "format": "gcc", "text": output.combined(), "root": root })).await?;
                report["command"] = json!(command);
                report["log_tail"] = json!(tail(&output.combined(), LOG_TAIL_BYTES));
                let status = if step.optional { "warn" } else { "fail" };
                let program = command.split_whitespace().next().unwrap_or("setup").to_string();
                Ok(StepResult::new(step, status, format!("{program} setup failed"), report))
            }
            Execution::Ran { output, report } => evaluate(&context.core, step, &root, &output, report).await,
        }
    };

    let mut cancel = context.cancel.clone();
    let timeout = Duration::from_secs(step.timeout_seconds.max(1));
    // Dropping the body stops its programs with everything they started (process::Tree).
    tokio::select! {
        result = tokio::time::timeout(timeout, body) => match result {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => StepResult::new(step, if step.optional { "warn" } else { "fail" }, "could not run", json!({ "message": error })),
            Err(_) => StepResult::new(step, "fail", format!("timed out after {}s", step.timeout_seconds), Value::Null),
        },
        _ = cancel.wait_for(|cancelled| *cancelled) => StepResult::new(step, "skipped", "cancelled", Value::Null),
    }
}

/// Runs the plan in waves: every step whose dependencies are done runs in the same wave, so
/// independent steps (tests and lint, or two languages) run concurrently.
pub async fn run_plan(context: Arc<RunContext>, plan: Vec<PlannedStep>, on_progress: impl Fn(&StepResult)) -> Vec<StepResult> {
    let mut results: HashMap<String, StepResult> = HashMap::new();
    let mut remaining: Vec<PlannedStep> = plan.clone();

    while !remaining.is_empty() {
        let cancelled = *context.cancel.borrow();
        let mut ready = Vec::new();
        let mut waiting = Vec::new();
        for step in remaining {
            if cancelled {
                let result = StepResult::new(&step, "skipped", "cancelled", Value::Null);
                on_progress(&result);
                results.insert(step.key(), result);
                continue;
            }
            let dependencies: Vec<Option<&StepResult>> = step.needs.iter().map(|id| results.get(&step.key_of(id))).collect();
            if let Some(blocker) = dependencies.iter().flatten().find(|dependency| !dependency.allows_dependents()) {
                let result = StepResult::new(&step, "skipped", format!("blocked by {}", blocker.name), Value::Null);
                on_progress(&result);
                results.insert(step.key(), result);
            } else if dependencies.iter().all(Option::is_some) {
                ready.push(step);
            } else {
                waiting.push(step);
            }
        }

        // A dependency that is not in the plan (removed by a platform filter or an override) never arrives.
        if ready.is_empty() {
            let planned: HashSet<String> = waiting.iter().map(PlannedStep::key).collect();
            let unavailable: Vec<StepResult> = waiting
                .iter()
                .filter(|step| step.needs.iter().any(|id| !planned.contains(&step.key_of(id)) && !results.contains_key(&step.key_of(id))))
                .map(|step| StepResult::new(step, "skipped", "a step it needs is not available here", Value::Null))
                .collect();
            for result in unavailable {
                on_progress(&result);
                results.insert(result.key.clone(), result);
            }
            let before = waiting.len();
            waiting.retain(|step| !results.contains_key(&step.key()));
            if waiting.len() == before {
                break; // a dependency cycle; the core rejects these, so this is only a safety net
            }
            remaining = waiting;
            continue;
        }

        // A benchmark runs alone: a build or a test next to it would change what it measures.
        let (mut benchmarks, others): (Vec<PlannedStep>, Vec<PlannedStep>) = ready.into_iter().partition(|step| step.format == "google-benchmark");
        let ready = if others.is_empty() { benchmarks.drain(..1).collect() } else { others };
        waiting.extend(benchmarks);

        let wave = futures_util::future::join_all(ready.iter().map(|step| run_step(&context, step))).await;
        for result in wave {
            on_progress(&result);
            results.insert(result.key.clone(), result);
        }
        remaining = waiting;
    }

    plan.iter().filter_map(|step| results.remove(&step.key())).collect()
}

pub struct VerifyRequest {
    pub root: PathBuf,
    pub tab_id: String,
    pub profiles_directory: PathBuf,
    pub ignore_project_config: bool,
}

pub async fn detect(core: &CoreBridge, root: &Path, worktree: &Path, profiles_directory: &Path, ignore_config: bool) -> Result<Value, String> {
    core.call(
        "project.detect",
        json!({
            "root": worktree,
            "config_root": root,
            "profiles_dir": profiles_directory,
            "ignore_config": ignore_config,
        }),
    )
    .await
}

pub async fn run_verification(
    app: AppHandle,
    core: Arc<CoreBridge>,
    trust_store: &TrustStore,
    request: VerifyRequest,
    cancel: watch::Receiver<bool>,
) -> Result<VerifyOutcome, String> {
    git::validate_tab_id(&request.tab_id)?;
    let worktree = git::worktree_path(&request.root, &request.tab_id);
    if !worktree.exists() {
        return Err("This tab has no worktree yet: run the agent first".to_string());
    }

    let detection = detect(&core, &request.root, &worktree, &request.profiles_directory, request.ignore_project_config).await?;
    let mut warnings: Vec<String> = detection["profile_errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    if let Some(error) = detection["config"]["error"].as_str().filter(|error| !error.is_empty()) {
        warnings.push(error.to_string());
    }

    let commands: Vec<String> = serde_json::from_value(detection["config"]["commands"].clone()).unwrap_or_default();
    if !request.ignore_project_config && !commands.is_empty() {
        let hash = trust::commands_hash(&commands);
        if !trust_store.is_trusted(&request.root, &hash).await {
            return Ok(VerifyOutcome { needs_trust: Some(TrustRequest { hash, commands }), steps: Vec::new(), warnings });
        }
    }

    let plan = plan_from_detection(&detection)?;
    if plan.is_empty() {
        let from_files: Vec<&str> = detection["languages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|language| language["from_files_only"].as_bool().unwrap_or(false))
            .filter_map(|language| language["name"].as_str())
            .collect();
        warnings.push(if from_files.is_empty() {
            "No language profile matched this project, so there is nothing to verify. Add a profile or .agentic_ide/config.json.".to_string()
        } else {
            format!(
                "This is {} code without a build file (such as CMakeLists.txt or pyproject.toml), so there is nothing to build or test. Add one, or set the steps in .agentic_ide/config.json.",
                from_files.join(" and ")
            )
        });
    }
    let entries: Vec<PlanEntry> = plan
        .iter()
        .map(|step| PlanEntry { key: step.key(), group: step.group.clone(), name: step.name.clone(), caption: step.caption.clone(), optional: step.optional })
        .collect();
    let _ = app.emit("verify-plan", PlanEvent { tab_id: request.tab_id.clone(), steps: entries });

    git::gather_commits(&request.root, &request.tab_id).await?;
    let changed_files = git::changed_files(&worktree)
        .await?
        .into_iter()
        .filter(|file| file.status != "deleted")
        .map(|file| file.path)
        .collect();
    let context = Arc::new(RunContext {
        core,
        builds: git::data_directory(&request.root).join("builds").join(&request.tab_id),
        root: request.root,
        worktree,
        changed_files,
        cancel,
    });

    let tab_id = request.tab_id.clone();
    let steps = run_plan(context, plan, |step| {
        let _ = app.emit("verify-progress", Progress { tab_id: tab_id.clone(), step: step.clone() });
    })
    .await;
    Ok(VerifyOutcome { needs_trust: None, steps, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::sync::Mutex;

    fn step(id: &str, needs: &[&str]) -> PlannedStep {
        serde_json::from_value(json!({
            "profile": "demo", "id": id, "name": id, "run": ["true"], "format": "exit-code",
            "needs": needs, "directory": "app"
        }))
        .unwrap()
    }

    #[test]
    fn placeholders_and_files_expand() {
        let mut planned = step("lint", &[]);
        planned.files_extensions = vec![".py".to_string()];
        planned.run = vec!["ruff".into(), "--out={report}".into(), "{files}".into(), "{build_dir}/x".into()];
        let changed = vec!["app/main.py".to_string(), "app/readme.md".to_string(), "other/x.py".to_string()];
        let files = files_for(&planned, &changed);
        assert_eq!(files, vec!["main.py".to_string()]);

        let values = placeholders(&planned, Path::new("/work"), Path::new("/data/builds/tab"));
        let arguments = expand(&planned.run, &values, &files);
        assert_eq!(arguments[0], "ruff");
        assert!(arguments[1].starts_with("--out=/data/builds/tab/reports/demo-app-lint."));
        assert_eq!(arguments[2], "main.py");
        assert_eq!(arguments[3], "/data/builds/tab/demo-app/x");
        assert_eq!(values.root, Path::new("/work/app"));
    }

    #[test]
    fn plan_groups_steps_by_language_and_folder() {
        let detection = json!({
            "languages": [{"name": "Rust", "directory": "api", "steps": [
                {"profile": "rust", "id": "build", "name": "Build", "run": ["cargo", "build"], "format": "rustc", "directory": "api"}
            ]}],
            "extra_steps": [{"profile": "project", "id": "fmt", "name": "Format", "run": ["x"], "format": "exit-code", "directory": ""}]
        });
        let plan = plan_from_detection(&detection).unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].group, "Rust · api");
        assert_eq!(plan[0].key(), "rust:api:build");
        assert_eq!(plan[0].timeout_seconds, 600);
        assert_eq!(plan[1].group, "Project");
    }

    // For the tests that run real processes, which are Unix only.
    #[cfg(unix)]
    async fn test_context() -> Option<(Arc<RunContext>, watch::Sender<bool>, PathBuf)> {
        let core_path = crate::core_bridge::locate_core()?;
        let core = Arc::new(CoreBridge::spawn(core_path).await.ok()?);
        let directory = std::env::temp_dir().join(format!("agentic_ide_verify_{}_{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(directory.join("app")).ok()?;
        let (sender, receiver) = watch::channel(false);
        let context = RunContext {
            core,
            root: directory.clone(),
            worktree: directory.clone(),
            builds: directory.join("builds"),
            changed_files: Vec::new(),
            cancel: receiver,
        };
        Some((Arc::new(context), sender, directory))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn waves_block_dependents_of_failed_steps() {
        let Some((context, _cancel, directory)) = test_context().await else { return };
        let mut build = step("build", &[]);
        build.run = vec!["false".into()];
        let test = step("test", &["build"]);
        let mut lint = step("lint", &[]);
        lint.optional = true;
        lint.run = vec!["sh".into(), "-c".into(), "echo 'main.go:3:1: unused' && exit 1".into()];
        lint.format = "gcc".into();

        let seen = Mutex::new(Vec::new());
        let results = run_plan(context, vec![build, test, lint], |result| seen.lock().unwrap().push(result.key.clone())).await;
        let status: Vec<(&str, &str)> = results.iter().map(|result| (result.name.as_str(), result.status.as_str())).collect();
        assert_eq!(status, vec![("build", "fail"), ("test", "skipped"), ("lint", "warn")]);
        assert_eq!(results[1].summary, "blocked by build");
        assert_eq!(results[2].summary, "1 error");
        assert_eq!(seen.lock().unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn junit_report_file_decides_the_test_status() {
        let Some((context, _cancel, directory)) = test_context().await else { return };
        let mut test = step("test", &[]);
        test.format = "junit".into();
        test.report = "file".into();
        let xml = r#"<testsuite><testcase name="a"/><testcase name="b"><failure/></testcase></testsuite>"#;
        test.run = vec!["sh".into(), "-c".into(), format!("printf '{xml}' > \"$0\"; exit 1"), "{report}".into()];

        let results = run_plan(context, vec![test], |_| {}).await;
        assert_eq!(results[0].status, "fail");
        assert_eq!(results[0].summary, "1 / 2");
        assert_eq!(results[0].detail["failed_tests"][0], "b");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn missing_tools_timeouts_and_cancel() {
        let Some((context, cancel, directory)) = test_context().await else { return };
        let mut missing = step("build", &[]);
        missing.tools = vec!["surely-not-a-real-tool".into()];
        let mut slow = step("slow", &[]);
        slow.run = vec!["sleep".into(), "30".into()];
        slow.timeout_seconds = 1;

        let results = run_plan(context.clone(), vec![missing, slow], |_| {}).await;
        assert_eq!(results[0].status, "missing");
        assert!(results[0].detail["hint"].as_str().unwrap().contains("surely-not-a-real-tool"));
        assert_eq!(results[1].summary, "timed out after 1s");

        let mut long = step("long", &[]);
        long.run = vec!["sleep".into(), "30".into()];
        let after = step("after", &["long"]);
        let stopper = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = cancel.send(true);
        });
        let started = std::time::Instant::now();
        let results = run_plan(context, vec![long, after], |_| {}).await;
        stopper.await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!(results[0].summary, "cancelled");
        assert_eq!(results[1].status, "skipped");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_timeout_and_a_cancel_stop_everything_a_step_started() {
        use crate::process::tests::{is_running, wait_for_pid};
        let Some((context, cancel, directory)) = test_context().await else { return };
        // As ctest does: the step starts another program and waits for it.
        let starts_another = |id: &str, timeout: u64| {
            let mut planned = step(id, &[]);
            planned.run = vec!["sh".into(), "-c".into(), "sleep 61 & echo $! > \"$0\"; wait".into(), directory.join(id).to_string_lossy().into_owned()];
            planned.timeout_seconds = timeout;
            planned
        };
        let results = run_plan(context.clone(), vec![starts_another("slow", 1)], |_| {}).await;
        assert_eq!(results[0].summary, "timed out after 1s");
        let started = wait_for_pid(&directory.join("slow")).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!is_running(&started), "the test program went on after the timeout");

        let file = directory.join("cancelled");
        let stopper = tokio::spawn(async move {
            let pid = wait_for_pid(&file).await;
            let _ = cancel.send(true);
            pid
        });
        let results = run_plan(context, vec![starts_another("cancelled", 60)], |_| {}).await;
        assert_eq!(results[0].summary, "cancelled");
        let started = stopper.await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!is_running(&started), "the test program went on after Stop");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn benchmarks_are_measured_alone() {
        let Some((context, _cancel, directory)) = test_context().await else { return };
        // Each run writes when it starts and ends; nothing may come between the two.
        let log = directory.join("log").to_string_lossy().into_owned();
        let recorded = |id: &str, format: &str| {
            let mut planned = step(id, &[]);
            planned.format = format.into();
            planned.directory = String::new();
            planned.run = vec!["sh".into(), "-c".into(), "echo start >> \"$0\"; sleep 0.4; echo end >> \"$0\"; echo '{\"benchmarks\":[]}'".into(), log.clone()];
            planned
        };
        for args in [vec!["init", "-q"], vec!["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "initial"]] {
            process::run_checked("git", &args, &directory).await.unwrap();
        }
        run_plan(context, vec![recorded("bench", "google-benchmark"), recorded("lint", "exit-code")], |_| {}).await;
        let lines = std::fs::read_to_string(&log).unwrap();
        assert_eq!(lines.lines().collect::<Vec<_>>(), ["start", "end"].repeat(3), "the baseline, the agent's version and the lint step run one at a time");
        let _ = std::fs::remove_dir_all(directory);
    }

    fn source_files(root: &Path, relative: &str, files: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(root.join(relative)) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = if relative.is_empty() { name.clone() } else { format!("{relative}/{name}") };
            if entry.path().is_dir() {
                if !["node_modules", "target", "dist", ".git"].contains(&name.as_str()) && !name.starts_with('.') {
                    source_files(root, &path, files);
                }
            } else {
                files.push(path);
            }
        }
    }

    /// Runs every project in $SAMPLES_DIR through detection and the real tools, and prints the results.
    /// cargo test sample_projects -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn sample_projects() {
        let Ok(samples) = std::env::var("SAMPLES_DIR") else { return };
        let core = Arc::new(CoreBridge::spawn(crate::core_bridge::locate_core().expect("agentcore")).await.unwrap());
        let mut names: Vec<String> = std::fs::read_dir(&samples).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        for name in names {
            let root = Path::new(&samples).join(&name);
            let detection = detect(&core, &root, &root, Path::new("/nonexistent"), false).await.unwrap();
            let plan = plan_from_detection(&detection).unwrap();
            let mut changed_files = Vec::new();
            source_files(&root, "", &mut changed_files);
            let (_sender, cancel) = watch::channel(false);
            let context = Arc::new(RunContext {
                core: core.clone(),
                root: root.clone(),
                worktree: root.clone(),
                builds: std::env::temp_dir().join("agentic_samples_builds").join(&name),
                changed_files,
                cancel,
            });
            let started = std::time::Instant::now();
            let results = run_plan(context, plan, |_| {}).await;
            let versions: Vec<&str> = detection["languages"].as_array().unwrap().iter().map(|language| language["version"].as_str().unwrap_or("")).collect();
            println!("\n== {name} ({}) {:.1}s", versions.join(", "), started.elapsed().as_secs_f64());
            for result in results {
                println!("   {:<11} {:<8} {}", result.name, result.status, result.summary);
                if std::env::var("SAMPLES_VERBOSE").is_ok() && result.status != "pass" {
                    println!("{}", serde_json::to_string(&result.detail).unwrap().chars().take(600).collect::<String>());
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn relative_programs_run_from_the_step_folder() {
        let Some((context, _cancel, directory)) = test_context().await else { return };
        let script = directory.join("app").join("gradlew");
        std::fs::write(&script, "#!/bin/sh\nexit 0\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut build = step("build", &[]);
        build.run = vec!["./gradlew".into(), "classes".into()];
        let results = run_plan(context, vec![build], |_| {}).await;
        assert_eq!(results[0].status, "pass", "{:?}", results[0].detail);
        let _ = std::fs::remove_dir_all(directory);
    }
}
