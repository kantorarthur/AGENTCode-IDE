//! Runs agents. Each deployed agent has its own git worktree and one conversation that every
//! message continues: the Claude agent CLI in headless mode (`-p --output-format stream-json`,
//! `--session-id` for the first message and `--resume` after it), authenticated with the user's
//! Anthropic API key. The agent's skills are added to its system prompt only, so they reach that
//! agent and no other, and nothing is written into the project for them.
//!
//! The "openai-chatgpt" provider runs Codex app-server on the user's ChatGPT plan, and the "local"
//! provider runs it on an open-source model from a server the user runs (see codex_agent.rs and
//! local_models.rs). The "opencode" provider runs OpenCode on Gemini, OpenRouter, DeepSeek or
//! Mistral with the user's key (see opencode_agent.rs). All of them emit the same "agent-event"
//! stream to the UI.

use crate::codex_agent;
use crate::core_bridge::CoreBridge;
use crate::{chatgpt, git, helpers, local_models, opencode_agent, process, secrets};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{oneshot, Mutex};

pub const ANTHROPIC_PROVIDER: &str = "anthropic";

/// Tools an edit run may use without asking. Shell access is limited to read-only git commands
/// plus the build and test commands of the detected languages (agent_commands in the profiles).
const EDIT_TOOLS: &[&str] = &["Read", "Edit", "Write", "Glob", "Grep", "Bash(git status:*)", "Bash(git diff:*)"];

/// A command name from a profile becomes a Bash permission. Names with anything but letters,
/// digits, '-', '_', '.' and '+' are dropped, so a profile cannot widen the pattern.
fn allowed_tools(agent_commands: &[String]) -> Vec<String> {
    let mut tools: Vec<String> = EDIT_TOOLS.iter().map(|tool| tool.to_string()).collect();
    for command in agent_commands {
        let valid = !command.is_empty()
            && command.len() <= 40
            && command
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | '+'));
        let tool = format!("Bash({command}:*)");
        if valid && !tools.contains(&tool) {
            tools.push(tool);
        }
    }
    tools
}

/// The detected languages' agent commands; an empty list (only the base tools) if detection fails.
async fn agent_commands(core: &CoreBridge, root: &Path, profiles_directory: &Path) -> Vec<String> {
    let params = json!({ "root": root, "config_root": root, "profiles_dir": profiles_directory });
    match core.call("project.detect", params).await {
        Ok(detection) => serde_json::from_value(detection["agent_commands"].clone()).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartAgentArgs {
    pub tab_id: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub project_root: String,
    /// Dry run: the agent only plans (no edits), in the project folder itself.
    pub plan_only: bool,
    pub prompt_tokens: u64,
    pub cli_path: Option<String>,
    pub codex_path: Option<String>,
    /// Claude: the conversation's id (a UUID chosen when the agent was deployed).
    #[serde(default)]
    pub session_id: Option<String>,
    /// Claude: true after the first message, so the CLI continues the conversation.
    #[serde(default)]
    pub resume: bool,
    /// Claude: what the CLI last said the conversation had cost, to tell what this message adds.
    #[serde(default)]
    pub session_cost_usd: Option<f64>,
    /// Codex: the thread to continue; reported back as a "session" event when it starts.
    #[serde(default)]
    pub thread_id: Option<String>,
    /// The agent's skills, appended to its system prompt.
    #[serde(default)]
    pub instructions: String,
    /// Open-source models: the server's address (Settings), such as http://localhost:11434/v1.
    #[serde(default)]
    pub local_server: Option<String>,
}

/// What runs a Codex-style turn.
enum Engine {
    Codex(codex_agent::Provider),
    OpenCode,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedAgent {
    pub worktree: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AgentEvent {
    tab_id: String,
    /// "message" (Claude stream-json), "activity", "helper", "result", "session", "stderr", "exited", "stopped", "error"
    kind: String,
    payload: Value,
}

pub struct AgentManager {
    running: Mutex<HashMap<String, oneshot::Sender<()>>>,
    profiles_directory: PathBuf,
}

fn emit(app: &AppHandle, tab_id: &str, kind: &str, payload: Value) {
    // What happened to each agent, never what it was asked or answered.
    match kind {
        "error" => log::warn!("Agent {tab_id}: {}", payload.as_str().unwrap_or_default()),
        "exited" => log::info!("Agent {tab_id} exited with {}", payload["code"]),
        "stopped" => log::info!("Agent {tab_id} stopped"),
        _ => {}
    }
    let _ = app.emit(
        "agent-event",
        AgentEvent {
            tab_id: tab_id.to_string(),
            kind: kind.to_string(),
            payload,
        },
    );
}

pub(crate) fn resolve_cli(cli_path: Option<&str>) -> Result<PathBuf, String> {
    if let Some(path) = cli_path.filter(|path| !path.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }
    // `which` honours PATHEXT, so the npm shim claude.cmd is found on Windows.
    which::which("claude").map_err(|_| {
        "The Claude agent CLI was not found. Install it with `npm install -g @anthropic-ai/claude-code` or set its path in Settings.".to_string()
    })
}

/// Where an agent's skills are written for `--append-system-prompt-file`: the IDE's data folder,
/// which git ignores, never the agent's worktree (its diff would show them).
fn instructions_file(root: &Path, tab_id: &str) -> PathBuf {
    git::data_directory(root).join("agents").join(tab_id).join("instructions.md")
}

fn build_command(cli: &Path, args: &StartAgentArgs, directory: &Path, api_key: &str, tools: &[String], instructions: Option<&Path>) -> Command {
    let mut command = Command::new(cli);
    command
        .current_dir(directory)
        .arg("-p")
        .args(["--model", &args.model])
        .args(["--output-format", "stream-json", "--verbose"])
        .env("ANTHROPIC_API_KEY", api_key)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if let Some(session_id) = &args.session_id {
        command.args([if args.resume { "--resume" } else { "--session-id" }, session_id]);
    }
    if let Some(file) = instructions {
        command.arg("--append-system-prompt-file").arg(file);
    }
    if args.plan_only {
        command.args(["--permission-mode", "plan"]);
    } else {
        command.args(["--permission-mode", "acceptEdits"]);
        command.arg("--allowedTools").args(tools);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// Turns the CLI's final "result" message into a run record for the cost forecast.
fn run_record(args: &StartAgentArgs, result: &Value) -> Value {
    let usage = &result["usage"];
    let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
    let input_tokens = count("input_tokens") + count("cache_creation_input_tokens") + count("cache_read_input_tokens");
    let success = result.get("subtype").and_then(Value::as_str) == Some("success")
        && !result.get("is_error").and_then(Value::as_bool).unwrap_or(false);

    json!({
        "model": args.model,
        "prompt": args.prompt,
        "prompt_tokens": args.prompt_tokens,
        "input_tokens": input_tokens,
        "output_tokens": count("output_tokens"),
        "turns": result.get("num_turns").and_then(Value::as_u64).unwrap_or(0),
        "cost_usd": result.get("total_cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
        "success": success,
    })
}

/// From this version on, `total_cost_usd` counts a conversation from its first message; before, a
/// resumed one started again from zero.
const COUNTS_CONVERSATION_SINCE: (u64, u64, u64) = (2, 1, 277);

fn counts_conversation(version: &str) -> bool {
    let mut parts = version.split(['.', '-', ' ']).map(|part| part.parse::<u64>().ok());
    match (parts.next().flatten(), parts.next().flatten(), parts.next().flatten()) {
        (Some(major), Some(minor), Some(patch)) => (major, minor, patch) >= COUNTS_CONVERSATION_SINCE,
        _ => false,
    }
}

/// The answers of one run. A run gives several `result` messages when helpers work in the
/// background: the agent answers, and again as each of them finishes. They become one, once the
/// CLI has ended: until then its helpers may still change files.
#[derive(Default)]
struct ClaudeRun {
    version: String,
    results: Vec<Value>,
}

impl ClaudeRun {
    /// Takes in what the run's end is made of; true for a `result`, which is kept until then.
    fn read(&mut self, message: &Value) -> bool {
        if let Some(version) = message["claude_code_version"].as_str() {
            self.version = version.to_string();
        }
        let result = message["type"] == "result";
        if result {
            self.results.push(message.clone());
        }
        result
    }

    /// The conversation's cost as the CLI counts it, and what this run added to it.
    fn costs(&self, args: &StartAgentArgs) -> Option<(f64, f64)> {
        let total = self.results.iter().rev().find_map(|result| result["total_cost_usd"].as_f64())?;
        let before = args.session_cost_usd.filter(|before| args.resume && counts_conversation(&self.version) && *before <= total);
        Some((total, total - before.unwrap_or(0.0)))
    }

    fn text(&self) -> String {
        let mut texts: Vec<&str> = Vec::new();
        for text in self.results.iter().filter_map(|result| result["result"].as_str()).map(str::trim) {
            if !text.is_empty() && !texts.contains(&text) {
                texts.push(text);
            }
        }
        texts.join("\n\n")
    }

    /// One `result` for the whole run: every answer in order, their tokens and steps added up,
    /// `total_cost_usd` what the run cost and `session_cost_usd` what the conversation has cost.
    fn result(&self, args: &StartAgentArgs) -> Option<Value> {
        let mut merged = self.results.last()?.clone();
        let sum = |read: &dyn Fn(&Value) -> Option<u64>| self.results.iter().filter_map(read).sum::<u64>();
        merged["result"] = json!(self.text());
        merged["num_turns"] = json!(sum(&|result| result["num_turns"].as_u64()));
        for key in ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"] {
            merged["usage"][key] = json!(sum(&|result| result["usage"][key].as_u64()));
        }
        if let Some((conversation, run)) = self.costs(args) {
            merged["total_cost_usd"] = json!(run);
            merged["session_cost_usd"] = json!(conversation);
        }
        Some(merged)
    }

    /// What a stopped run had answered and cost, if it had got that far. The conversation's cost is
    /// left out: the CLI saves it when it ends by itself, so the next message counts from before.
    fn stopped(&self, args: &StartAgentArgs) -> Value {
        match self.costs(args) {
            Some((_, run)) => json!({ "text": self.text(), "costUsd": run }),
            None => Value::Null,
        }
    }
}

impl AgentManager {
    pub fn new(profiles_directory: PathBuf) -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
            profiles_directory,
        }
    }

    /// Takes the tab for a run, before anything slow (a worktree, a sign-in): from here on Stop works,
    /// and reaches the agent as soon as it runs.
    async fn reserve(&self, tab_id: &str) -> Result<oneshot::Receiver<()>, String> {
        let mut running = self.running.lock().await;
        if running.contains_key(tab_id) {
            return Err("This tab already has a running agent".to_string());
        }
        let (stop_sender, stop_receiver) = oneshot::channel();
        running.insert(tab_id.to_string(), stop_sender);
        Ok(stop_receiver)
    }

    pub async fn start(
        self: Arc<Self>,
        app: AppHandle,
        core: Arc<CoreBridge>,
        chatgpt_store: Arc<chatgpt::Store>,
        args: StartAgentArgs,
    ) -> Result<StartedAgent, String> {
        git::validate_tab_id(&args.tab_id)?;
        let tab_id = args.tab_id.clone();
        let stop_receiver = self.reserve(&tab_id).await?;
        let started = self.clone().launch(app, core, chatgpt_store, args, stop_receiver).await;
        if started.is_err() {
            self.running.lock().await.remove(&tab_id);
        }
        started
    }

    async fn launch(
        self: Arc<Self>,
        app: AppHandle,
        core: Arc<CoreBridge>,
        chatgpt_store: Arc<chatgpt::Store>,
        args: StartAgentArgs,
        mut stop_receiver: oneshot::Receiver<()>,
    ) -> Result<StartedAgent, String> {
        match args.provider.as_str() {
            ANTHROPIC_PROVIDER => {}
            chatgpt::PROVIDER => {
                let access_token = chatgpt::access_token(&chatgpt_store).await?;
                return self.start_runner(app, core, Engine::Codex(codex_agent::Provider::ChatGpt { access_token }), args, stop_receiver).await;
            }
            local_models::PROVIDER => {
                let server = args.local_server.as_deref().filter(|server| !server.trim().is_empty()).ok_or("Set the server for open-source models in Settings first")?;
                let base_url = local_models::server_url(server)?;
                return self.start_runner(app, core, Engine::Codex(codex_agent::Provider::Local { base_url }), args, stop_receiver).await;
            }
            opencode_agent::PROVIDER => return self.start_runner(app, core, Engine::OpenCode, args, stop_receiver).await,
            other => return Err(format!("Provider '{other}' is not available yet")),
        }

        let api_key = secrets::get_api_key(ANTHROPIC_PROVIDER)?
            .ok_or("Add your Anthropic API key in Settings first")?;
        let cli = resolve_cli(args.cli_path.as_deref())?;
        let root = PathBuf::from(&args.project_root);

        let (directory, worktree) = if args.plan_only {
            (root.clone(), None)
        } else {
            let path = git::create_worktree(&root, &args.tab_id).await?;
            (path.clone(), Some(path.to_string_lossy().into_owned()))
        };

        if let Some(session_id) = &args.session_id {
            uuid::Uuid::parse_str(session_id).map_err(|_| "The agent's conversation id is not valid".to_string())?;
        }
        let instructions = if args.instructions.trim().is_empty() {
            None
        } else {
            let file = instructions_file(&root, &args.tab_id);
            if let Some(folder) = file.parent() {
                std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
            }
            std::fs::write(&file, &args.instructions).map_err(|error| format!("Cannot write the agent's skills: {error}"))?;
            Some(file)
        };
        let tools = allowed_tools(&agent_commands(&core, &root, &self.profiles_directory).await);
        let mut command = build_command(&cli, &args, &directory, &api_key, &tools, instructions.as_deref());
        process::own_tree(&mut command);
        let mut child = command.spawn().map_err(|error| format!("Cannot start the agent: {error}"))?;
        let tree = process::Tree::of(&child);

        // The prompt goes through stdin: no quoting problems with batch shims on Windows.
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(args.prompt.as_bytes())
                .await
                .map_err(|error| format!("Cannot send the prompt: {error}"))?;
        }
        let stdout = child.stdout.take().ok_or("The agent has no stdout")?;
        let stderr = child.stderr.take().ok_or("The agent has no stderr")?;

        let stderr_app = app.clone();
        let stderr_tab = args.tab_id.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                emit(&stderr_app, &stderr_tab, "stderr", Value::String(line));
            }
        });

        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut stopped = false;
            let mut run = ClaudeRun::default();
            let mut helpers = helpers::ClaudeHelpers::default();
            loop {
                tokio::select! {
                    line = lines.next_line() => {
                        let Ok(Some(line)) = line else { break };
                        let Ok(message) = serde_json::from_str::<Value>(&line) else {
                            emit(&app, &args.tab_id, "stderr", Value::String(line));
                            continue;
                        };
                        for update in helpers.read(&message) {
                            emit(&app, &args.tab_id, "helper", json!(update));
                        }
                        // The agent's own messages; its answer waits for the end.
                        if !run.read(&message) && !helpers::is_from_helper(&message) {
                            emit(&app, &args.tab_id, "message", message);
                        }
                    }
                    _ = &mut stop_receiver => {
                        stopped = true;
                        break;
                    }
                }
            }
            if stopped {
                drop(tree); // With the commands it was running, and node behind claude.cmd.
                let _ = child.kill().await;
            } else {
                tree.finished();
            }

            let code = child.wait().await.ok().and_then(|status| status.code());
            manager.running.lock().await.remove(&args.tab_id);
            if stopped {
                emit(&app, &args.tab_id, "stopped", run.stopped(&args));
            } else if let Some(result) = run.result(&args) {
                if !args.plan_only {
                    let params = json!({ "root": args.project_root, "run": run_record(&args, &result) });
                    if let Err(error) = core.call("runs.record", params).await {
                        emit(&app, &args.tab_id, "error", Value::String(error));
                    }
                }
                emit(&app, &args.tab_id, "message", result);
            } else {
                emit(&app, &args.tab_id, "exited", json!({ "code": code }));
            }
        });

        Ok(StartedAgent { worktree })
    }

    /// Codex or OpenCode: a process per turn that reports through codex_agent::Event.
    async fn start_runner(
        self: Arc<Self>,
        app: AppHandle,
        core: Arc<CoreBridge>,
        engine: Engine,
        args: StartAgentArgs,
        stop_receiver: oneshot::Receiver<()>,
    ) -> Result<StartedAgent, String> {
        let cli = match &engine {
            Engine::Codex(_) => codex_agent::resolve_cli(args.codex_path.as_deref())?,
            Engine::OpenCode => opencode_agent::resolve_cli(None)?,
        };
        let root = PathBuf::from(&args.project_root);
        let (directory, worktree) = if args.plan_only {
            (root.clone(), None)
        } else {
            let path = git::create_worktree(&root, &args.tab_id).await?;
            (path.clone(), Some(path.to_string_lossy().into_owned()))
        };

        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut result = None;
            let report = |event| match event {
                codex_agent::Event::Activity(line) => emit(&app, &args.tab_id, "activity", Value::String(line)),
                codex_agent::Event::Helper(update) => emit(&app, &args.tab_id, "helper", json!(update)),
                codex_agent::Event::Thread(thread_id) => emit(&app, &args.tab_id, "session", json!({ "threadId": thread_id })),
                codex_agent::Event::Result { success, text, input_tokens, output_tokens, cost_usd, requests } => {
                    result = Some(json!({
                        "success": success,
                        "text": text,
                        "inputTokens": input_tokens,
                        "outputTokens": output_tokens,
                        "turns": requests,
                        "costUsd": cost_usd,
                    }));
                }
            };
            let outcome = match engine {
                Engine::Codex(provider) => {
                    let job = codex_agent::Run {
                        cli,
                        provider,
                        model: args.model.clone(),
                        prompt: args.prompt.clone(),
                        directory,
                        plan_only: args.plan_only,
                        thread_id: args.thread_id.clone(),
                        instructions: args.instructions.clone(),
                        override_instructions: None,
                    };
                    codex_agent::run(job, stop_receiver, report).await
                }
                Engine::OpenCode => {
                    let job = opencode_agent::Run {
                        cli,
                        model: args.model.clone(),
                        prompt: args.prompt.clone(),
                        directory,
                        plan_only: args.plan_only,
                        session_id: args.thread_id.clone(),
                        instructions: args.instructions.clone(),
                        override_instructions: None,
                    };
                    opencode_agent::run(job, stop_receiver, report).await
                }
            };
            manager.running.lock().await.remove(&args.tab_id);

            match (outcome, result) {
                (Err(error), _) if error == "stopped" => emit(&app, &args.tab_id, "stopped", Value::Null),
                (_, Some(result)) => {
                    if !args.plan_only {
                        // Zero on the ChatGPT plan and on the user's own model server; OpenCode
                        // reports what the provider charges.
                        let run = json!({
                            "model": args.model,
                            "prompt": args.prompt,
                            "prompt_tokens": args.prompt_tokens,
                            "input_tokens": result["inputTokens"],
                            "output_tokens": result["outputTokens"],
                            // The forecast learns how many requests a run takes.
                            "turns": result["turns"],
                            "cost_usd": result["costUsd"],
                            "success": result["success"],
                        });
                        if let Err(error) = core.call("runs.record", json!({ "root": args.project_root, "run": run })).await {
                            emit(&app, &args.tab_id, "error", Value::String(error));
                        }
                    }
                    emit(&app, &args.tab_id, "result", result);
                }
                (Err(error), None) => {
                    emit(&app, &args.tab_id, "error", Value::String(error));
                    emit(&app, &args.tab_id, "exited", json!({ "code": null }));
                }
                (Ok(()), None) => emit(&app, &args.tab_id, "exited", json!({ "code": null })),
            }
        });

        Ok(StartedAgent { worktree })
    }

    pub async fn stop(&self, tab_id: &str) -> bool {
        match self.running.lock().await.remove(tab_id) {
            Some(sender) => sender.send(()).is_ok(),
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    fn arguments(command: &Command) -> Vec<String> {
        command.as_std().get_args().map(OsStr::to_string_lossy).map(|argument| argument.into_owned()).collect()
    }

    fn chat_args(resume: bool) -> StartAgentArgs {
        StartAgentArgs {
            tab_id: "optimizer-1".to_string(),
            provider: ANTHROPIC_PROVIDER.to_string(),
            model: "claude-sonnet-5-5".to_string(),
            prompt: "and now the tests".to_string(),
            project_root: "/tmp".to_string(),
            plan_only: false,
            prompt_tokens: 0,
            cli_path: None,
            codex_path: None,
            session_id: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
            resume,
            session_cost_usd: None,
            thread_id: None,
            instructions: "Use -O3.".to_string(),
            local_server: None,
        }
    }

    #[test]
    fn chat_agents_start_then_continue_their_conversation() {
        let first = arguments(&build_command(Path::new("claude"), &chat_args(false), Path::new("/tmp"), "key", &[], Some(Path::new("/data/instructions.md"))));
        let session = first.iter().position(|argument| argument == "--session-id").expect("first message names the session");
        assert_eq!(first[session + 1], "550e8400-e29b-41d4-a716-446655440000");
        assert!(!first.contains(&"--resume".to_string()));
        let skills = first.iter().position(|argument| argument == "--append-system-prompt-file").unwrap();
        assert_eq!(first[skills + 1], "/data/instructions.md");

        let next = arguments(&build_command(Path::new("claude"), &chat_args(true), Path::new("/tmp"), "key", &[], None));
        assert!(next.contains(&"--resume".to_string()) && !next.contains(&"--session-id".to_string()));
        assert!(!next.contains(&"--append-system-prompt-file".to_string()));
        assert!(instructions_file(Path::new("/p"), "optimizer-1").ends_with(".agentic_ide/agents/optimizer-1/instructions.md"));
    }

    use super::*;

    #[tokio::test]
    async fn stop_counts_from_the_moment_an_agent_is_started() {
        let manager = AgentManager::new(PathBuf::from("/nowhere"));
        let mut stop = manager.reserve("optimizer-1").await.unwrap();
        assert!(manager.reserve("optimizer-1").await.is_err(), "one run at a time");
        assert!(stop.try_recv().is_err());
        assert!(manager.stop("optimizer-1").await, "its worktree is still being made");
        assert!(stop.try_recv().is_ok(), "the run hears of it");
        assert!(!manager.stop("optimizer-1").await);
    }

    #[test]
    fn agent_commands_become_bash_permissions() {
        let tools = allowed_tools(&["cargo".to_string(), "npx".to_string(), "rm -rf /".to_string(), "x*".to_string(), "cargo".to_string()]);
        assert!(tools.contains(&"Bash(cargo:*)".to_string()));
        assert!(tools.contains(&"Bash(npx:*)".to_string()));
        assert!(tools.contains(&"Read".to_string()));
        assert_eq!(tools.iter().filter(|tool| tool.starts_with("Bash(cargo")).count(), 1);
        assert!(!tools.iter().any(|tool| tool.contains("rm") || tool.contains("x*")));
    }

    fn claude_run(version: &str, results: &[Value]) -> ClaudeRun {
        let mut run = ClaudeRun::default();
        assert!(!run.read(&json!({ "type": "system", "subtype": "init", "claude_code_version": version })));
        assert!(results.iter().all(|result| run.read(result)));
        run
    }

    fn result(text: &str, tokens: u64, cost: f64) -> Value {
        json!({ "type": "result", "subtype": "success", "is_error": false, "result": text, "num_turns": 1, "total_cost_usd": cost, "usage": { "input_tokens": tokens, "output_tokens": 100 } })
    }

    #[test]
    fn several_results_are_one_answer_paid_once() {
        // Two helpers in the background, as Claude Code 2.1.357 reports them.
        let run = claude_run("2.1.357", &[result("Two helpers are on it.", 2000, 0.024), result("Both are done.", 1000, 0.024), result("Both are done.", 1000, 0.024)]);
        let merged = run.result(&chat_args(false)).unwrap();
        assert_eq!(merged["result"], "Two helpers are on it.\n\nBoth are done.");
        assert_eq!((merged["total_cost_usd"].as_f64(), merged["session_cost_usd"].as_f64()), (Some(0.024), Some(0.024)));
        assert_eq!((merged["usage"]["input_tokens"].as_u64(), merged["usage"]["output_tokens"].as_u64(), merged["num_turns"].as_u64()), (Some(4000), Some(300), Some(3)));
        assert_eq!(run_record(&chat_args(false), &merged)["cost_usd"], 0.024);
        assert!(claude_run("2.1.357", &[]).result(&chat_args(false)).is_none());
    }

    #[test]
    fn a_message_costs_what_it_added_to_the_conversation() {
        let args = |resume: bool, before: Option<f64>| StartAgentArgs { session_cost_usd: before, ..chat_args(resume) };
        let cost = |version: &str, args: &StartAgentArgs| claude_run(version, &[result("Done.", 1000, 0.027)]).result(args).unwrap()["total_cost_usd"].as_f64().unwrap();
        assert!((cost("2.1.357", &args(true, Some(0.024))) - 0.003).abs() < 1e-9);
        assert_eq!(cost("2.1.276", &args(true, Some(0.024))), 0.027, "it counted each message alone");
        assert_eq!(cost("2.1.357", &args(true, Some(0.5))), 0.027, "the conversation's cost was not kept");
        assert_eq!(cost("2.1.357", &args(true, None)), 0.027);
        assert_eq!(cost("2.1.357", &args(false, Some(0.024))), 0.027, "a new conversation");
        assert!(counts_conversation("2.1.277") && counts_conversation("3.0.0") && !counts_conversation("2.0.999") && !counts_conversation(""));

        // Stopped after a first answer: that much is paid.
        let stopped = claude_run("2.1.357", &[result("Started two helpers.", 1000, 0.027)]).stopped(&args(true, Some(0.024)));
        assert_eq!(stopped["text"], "Started two helpers.");
        assert!((stopped["costUsd"].as_f64().unwrap() - 0.003).abs() < 1e-9);
        assert_eq!(claude_run("2.1.357", &[]).stopped(&args(true, None)), Value::Null);
    }

    #[test]
    fn result_message_becomes_run_record() {
        let args = StartAgentArgs {
            tab_id: "opus-1".to_string(),
            provider: ANTHROPIC_PROVIDER.to_string(),
            model: "claude-opus-5-5".to_string(),
            prompt: "make it faster".to_string(),
            project_root: "/tmp".to_string(),
            plan_only: false,
            prompt_tokens: 1200,
            cli_path: None,
            codex_path: None,
            session_id: None,
            resume: false,
            session_cost_usd: None,
            thread_id: None,
            instructions: String::new(),
            local_server: None,
        };
        let result = json!({
            "type": "result", "subtype": "success", "is_error": false, "num_turns": 4, "total_cost_usd": 0.61,
            "usage": { "input_tokens": 100, "cache_creation_input_tokens": 2000, "cache_read_input_tokens": 16000, "output_tokens": 9100 }
        });
        let record = run_record(&args, &result);
        assert_eq!(record["input_tokens"], 18100);
        assert_eq!(record["output_tokens"], 9100);
        assert_eq!(record["turns"], 4);
        assert_eq!(record["success"], true);
        assert_eq!(record["prompt_tokens"], 1200);
    }
}
