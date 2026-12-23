//! Runs an agent through Codex app-server, on one of two kinds of model:
//!
//! - the user's ChatGPT plan, as documented in
//!   https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server
//!   The access token from "Sign in with ChatGPT" goes in the ACCESS_TOKEN environment variable,
//!   so Codex needs no sign-in of its own;
//! - an open-source model on a server the user runs (Ollama, LM Studio, ...), see local_models.rs.
//!
//! Both are custom model providers given on the command line, so the user's own Codex settings
//! (~/.codex/config.toml) are not changed. The app-server speaks newline-delimited JSON-RPC on
//! stdin/stdout.

use crate::helpers::{self, Status, Update};
use crate::process::{own_tree, Tree};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::oneshot;

const PLAN_ONLY_INSTRUCTIONS: &str = "Do not modify any files. Read the project and answer with a short plan: \
which files you would change, and what you would change in each. End with the list of files.";

/// Where Codex sends the model's requests.
pub enum Provider {
    ChatGpt { access_token: String },
    /// A server that answers OpenAI's Responses API, checked by local_models::server_url.
    Local { base_url: String },
}

pub struct Run {
    pub cli: PathBuf,
    pub provider: Provider,
    pub model: String,
    pub prompt: String,
    pub directory: PathBuf,
    pub plan_only: bool,
    /// The conversation to continue; None starts a new one.
    pub thread_id: Option<String>,
    /// The agent's skills, as developer instructions.
    pub instructions: String,
    /// Developer instructions that replace both of the above (a review asks for its own answer).
    pub override_instructions: Option<String>,
}

/// What a Codex or OpenCode turn reports to the agent manager.
#[derive(Debug)]
pub enum Event {
    Activity(String),
    /// The conversation's id, to continue it with the next message.
    Thread(String),
    /// Something about a helper the agent started.
    Helper(Update),
    /// `cost_usd`: what the turn cost; zero on the ChatGPT plan and on the user's own server.
    /// `requests`: how many requests the model answered, when known (OpenCode's steps), else 1.
    Result { success: bool, text: String, input_tokens: u64, output_tokens: u64, cost_usd: f64, requests: u32 },
}

pub fn resolve_cli(cli_path: Option<&str>) -> Result<PathBuf, String> {
    if let Some(path) = cli_path.filter(|path| !path.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }
    which::which("codex").map_err(|_| "The Codex CLI was not found. Install it with `npm install -g @openai/codex` or set its path in Settings.".to_string())
}

/// A TOML string for a `-c key=value` override.
fn toml_string(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The `-c` overrides that point Codex at the provider. "openai", "ollama" and "lmstudio" are
/// Codex's own ids and cannot be redefined, so these have their own.
fn provider_settings(provider: &Provider) -> Vec<String> {
    match provider {
        Provider::ChatGpt { .. } => [
            "model_provider=\"openai_chatgpt_plan\"",
            "model_providers.openai_chatgpt_plan.name=\"ChatGPT plan\"",
            "model_providers.openai_chatgpt_plan.base_url=\"https://api.openai.com/v1\"",
            "model_providers.openai_chatgpt_plan.env_key=\"ACCESS_TOKEN\"",
            "model_providers.openai_chatgpt_plan.wire_api=\"responses\"",
            "model_providers.openai_chatgpt_plan.requires_openai_auth=false",
            "model_providers.openai_chatgpt_plan.supports_websockets=false",
        ]
        .iter()
        .map(|setting| setting.to_string())
        .collect(),
        // No key: local servers do not ask for one.
        Provider::Local { base_url } => vec![
            "model_provider=\"agentcode_local\"".to_string(),
            "model_providers.agentcode_local.name=\"Open-source model\"".to_string(),
            format!("model_providers.agentcode_local.base_url={}", toml_string(base_url)),
            "model_providers.agentcode_local.wire_api=\"responses\"".to_string(),
            "model_providers.agentcode_local.requires_openai_auth=false".to_string(),
            "model_providers.agentcode_local.supports_websockets=false".to_string(),
        ],
    }
}

fn command(cli: &Path, directory: &Path, provider: &Provider) -> Command {
    let mut command = Command::new(cli);
    command.current_dir(directory).args(["app-server", "--listen", "stdio://"]);
    for setting in provider_settings(provider) {
        command.arg("-c").arg(setting);
    }
    if let Provider::ChatGpt { access_token } = provider {
        command.env("ACCESS_TOKEN", access_token);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

struct Connection {
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl Connection {
    async fn send(&mut self, message: Value) -> Result<(), String> {
        let mut line = message.to_string();
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).await.map_err(|error| format!("Codex stopped: {error}"))?;
        self.stdin.flush().await.map_err(|error| format!("Codex stopped: {error}"))
    }

    async fn next_message(&mut self) -> Result<Value, String> {
        loop {
            let line = self
                .lines
                .next_line()
                .await
                .map_err(|error| error.to_string())?
                .ok_or("Codex exited unexpectedly")?;
            if let Ok(message) = serde_json::from_str::<Value>(&line) {
                return Ok(message);
            }
        }
    }

    /// Sends a request and waits for its response. Notifications that arrive meanwhile are dropped:
    /// before turn/start nothing worth showing happens.
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({ "id": id, "method": method, "params": params })).await?;
        loop {
            let message = self.next_message().await?;
            if message.get("id").and_then(Value::as_u64) == Some(id) && message.get("method").is_none() {
                if let Some(error) = message.get("error") {
                    return Err(format!("Codex {method} failed: {}", error["message"].as_str().unwrap_or("unknown error")));
                }
                return Ok(message["result"].clone());
            }
            self.answer_server_request(&message).await?;
        }
    }

    /// The server can ask for approvals or user input. Runs use approvalPolicy "never",
    /// so these should not happen; if they do, decline instead of hanging the agent.
    async fn answer_server_request(&mut self, message: &Value) -> Result<(), String> {
        let (Some(id), Some(method)) = (message.get("id"), message.get("method").and_then(Value::as_str)) else {
            return Ok(());
        };
        let response = match method {
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({ "id": id, "result": { "decision": "decline" } }),
            _ => json!({ "id": id, "error": { "code": -32601, "message": "Not supported by AGENTCode" } }),
        };
        self.send(response).await
    }
}

fn describe_item(item: &Value) -> Option<String> {
    match item["type"].as_str()? {
        "commandExecution" => Some(format!("$ {}", item["command"].as_str().unwrap_or("command"))),
        "fileChange" => {
            let paths: Vec<&str> = item["changes"].as_array()?.iter().filter_map(|change| change["path"].as_str()).collect();
            Some(format!("edit {}", paths.join(", ")))
        }
        "webSearch" => Some(format!("search {}", item["query"].as_str().unwrap_or(""))),
        "agentMessage" => item["text"].as_str().and_then(|text| text.lines().next()).map(|line| line.chars().take(140).collect()),
        "collabAgentToolCall" => match item["tool"].as_str()? {
            "spawnAgent" => Some(format!("helper: {}", helpers::first_line(item["prompt"].as_str().unwrap_or("")).unwrap_or_default())),
            "wait" => Some("waiting for its helpers".to_string()),
            _ => None,
        },
        "subAgentActivity" if item["kind"] == "started" => Some(format!("helper: {}", helper_name(item)?)),
        _ => None,
    }
}

/// A step line for a command or edit that failed, starting with "failed" so the chat can count
/// them: an agent whose commands keep failing is likely stuck.
fn describe_failure(item: &Value) -> Option<String> {
    match item["type"].as_str()? {
        "commandExecution" => {
            let code = item["exitCode"].as_i64();
            if item["status"] != "failed" && code.is_none_or(|code| code == 0) {
                return None;
            }
            let output = item["aggregatedOutput"].as_str().unwrap_or("");
            let first = output.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("");
            let first: String = first.chars().take(140).collect();
            let exit = code.map(|code| format!(" (exit {code})")).unwrap_or_default();
            Some(if first.is_empty() { format!("failed{exit}") } else { format!("failed{exit}: {first}") })
        }
        "fileChange" if item["status"] == "failed" => Some(format!("failed: {}", describe_item(item)?)),
        _ => None,
    }
}

/// The tokens of one turn. Codex counts a thread's tokens from its first turn on, so a turn's are the
/// thread's now less what it had before the turn: before the turn's first request (`last`).
#[derive(Clone, Copy, Default)]
struct TurnUsage {
    before: Option<(u64, u64)>,
    input_tokens: u64,
    output_tokens: u64,
}

impl TurnUsage {
    fn update(&mut self, usage: &Value) {
        let read = |part: &str| (usage[part]["inputTokens"].as_u64().unwrap_or(0), usage[part]["outputTokens"].as_u64().unwrap_or(0));
        let (total, last) = (read("total"), read("last"));
        // Without `last`, all of it: as much as is known.
        let before = *self.before.get_or_insert(if usage["last"].is_object() { (total.0.saturating_sub(last.0), total.1.saturating_sub(last.1)) } else { (0, 0) });
        self.input_tokens = total.0.saturating_sub(before.0);
        self.output_tokens = total.1.saturating_sub(before.1);
    }
}

/// What the agent called a helper: the last part of its path ("/root/check_tests").
fn helper_name(item: &Value) -> Option<String> {
    item["agentPath"].as_str()?.rsplit('/').next().filter(|name| !name.is_empty()).map(str::to_string)
}

/// The agent's helpers. Each is a thread of its own whose events come on the same connection. The
/// thread that starts one says so with a `collabAgentToolCall` or, with Codex's newer helpers, a
/// `subAgentActivity`; its own events can come before that.
#[derive(Default)]
struct Helpers {
    threads: HashMap<String, TurnUsage>,
}

impl Helpers {
    /// What an event says about helpers; `main` is the agent's own thread.
    fn read(&mut self, method: &str, params: &Value, main: &str) -> Vec<Update> {
        let thread = params["threadId"].as_str().unwrap_or(main);
        let item = &params["item"];
        if method == "thread/started" {
            let thread = &params["thread"];
            let (Some(id), Some(parent)) = (thread["id"].as_str(), thread["parentThreadId"].as_str()) else { return Vec::new() };
            let name = thread["agentNickname"].as_str().or(thread["agentRole"].as_str()).map(str::to_string);
            return vec![Update { parent: (parent != main).then(|| parent.to_string()), name, ..self.start(id) }];
        }
        let mut updates = Vec::new();
        match (method, item["type"].as_str()) {
            ("item/completed", Some("collabAgentToolCall")) if item["tool"] == "spawnAgent" => {
                let parent = item["senderThreadId"].as_str().filter(|sender| *sender != main).map(str::to_string);
                for id in item["receiverThreadIds"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    let prompt = item["prompt"].as_str().filter(|prompt| !prompt.is_empty());
                    updates.push(Update {
                        parent: parent.clone(),
                        task: prompt.and_then(helpers::first_line),
                        prompt: prompt.map(str::to_string),
                        model: item["model"].as_str().filter(|model| !model.is_empty()).map(str::to_string),
                        ..self.start(id)
                    });
                }
            }
            ("item/started", Some("subAgentActivity")) if item["kind"] == "started" => {
                if let Some(id) = item["agentThreadId"].as_str() {
                    let parent = (thread != main).then(|| thread.to_string());
                    updates.push(Update { parent, name: helper_name(item), model: item["model"].as_str().map(str::to_string), ..self.start(id) });
                }
            }
            _ => {}
        }
        if thread != main {
            updates.extend(self.read_own(method, params, thread));
        }
        updates
    }

    /// The first time a helper is heard of, it starts running.
    fn start(&mut self, id: &str) -> Update {
        let known = self.threads.insert(id.to_string(), self.threads.get(id).copied().unwrap_or_default());
        if known.is_some() { Update::of(id) } else { Update::started(id) }
    }

    /// An event of the helper's own thread.
    fn read_own(&mut self, method: &str, params: &Value, thread: &str) -> Option<Update> {
        let item = &params["item"];
        let first = self.start(thread);
        let update = match method {
            // Also when it is given more to do after it finished.
            "turn/started" => Update { status: Some(Status::Running), ..first.clone() },
            "item/started" if item["type"] != "agentMessage" => Update { step: describe_item(item), ..first.clone() },
            "item/completed" if item["type"] == "agentMessage" => Update { step: describe_item(item), answer: item["text"].as_str().and_then(helpers::answer), ..first.clone() },
            "item/completed" => Update { step: describe_failure(item), ..first.clone() },
            "error" => Update { step: params["error"]["message"].as_str().map(|text| format!("error: {text}")), ..first.clone() },
            "thread/tokenUsage/updated" => {
                let usage = self.threads.entry(thread.to_string()).or_default();
                usage.update(&params["tokenUsage"]);
                Update { tokens: Some(usage.input_tokens + usage.output_tokens), ..first.clone() }
            }
            "turn/completed" => {
                let turn = &params["turn"];
                let status = match turn["status"].as_str() {
                    Some("completed") => Status::Done,
                    Some("interrupted") => Status::Stopped,
                    _ => Status::Failed,
                };
                Update { answer: turn["error"]["message"].as_str().and_then(helpers::answer), started_at: first.started_at, ..Update::ended(thread, status) }
            }
            _ => first.clone(),
        };
        (update != Update::of(thread)).then_some(update)
    }
}

pub async fn run(job: Run, mut stop: oneshot::Receiver<()>, mut report: impl FnMut(Event)) -> Result<(), String> {
    let mut command = command(&job.cli, &job.directory, &job.provider);
    own_tree(&mut command);
    let mut child: Child = command.spawn().map_err(|error| format!("Cannot start Codex: {error}"))?;
    // Stopped with whatever it runs, however this ends: the app-server does not end by itself.
    let tree = Tree::of(&child);
    let stdin = child.stdin.take().ok_or("Codex has no stdin")?;
    let stdout = child.stdout.take().ok_or("Codex has no stdout")?;
    let mut connection = Connection {
        stdin,
        lines: BufReader::new(stdout).lines(),
        next_id: 0,
    };

    let turn = async {
        connection
            .request("initialize", json!({ "clientInfo": { "name": crate::chatgpt::APP_NAME, "title": crate::chatgpt::APP_NAME, "version": env!("AGENTCODE_VERSION") } }))
            .await?;
        connection.send(json!({ "method": "initialized" })).await?;

        let mut thread_params = json!({
            "model": job.model,
            "cwd": job.directory.to_string_lossy(),
            "approvalPolicy": "never",
            "sandbox": if job.plan_only { "read-only" } else { "workspace-write" },
        });
        if let Some(instructions) = &job.override_instructions {
            thread_params["developerInstructions"] = Value::String(instructions.clone());
        } else if job.plan_only {
            thread_params["developerInstructions"] = Value::String(PLAN_ONLY_INSTRUCTIONS.to_string());
        } else if !job.instructions.is_empty() {
            thread_params["developerInstructions"] = Value::String(job.instructions.clone());
        }
        // A chat agent's next message continues its thread (Codex keeps it on disk).
        let method = if let Some(thread_id) = &job.thread_id {
            thread_params["threadId"] = Value::String(thread_id.clone());
            "thread/resume"
        } else {
            "thread/start"
        };
        let thread = connection.request(method, thread_params).await?;
        let thread_id = thread["thread"]["id"].as_str().or(job.thread_id.as_deref()).ok_or("Codex did not return a thread id")?.to_string();
        report(Event::Thread(thread_id.clone()));

        let started = connection
            .request("turn/start", json!({ "threadId": thread_id, "input": [{ "type": "text", "text": job.prompt, "text_elements": [] }] }))
            .await?;

        let turn_id = started["turn"]["id"].clone();
        let mut final_text = String::new();
        let mut usage = TurnUsage::default();
        let mut helpers = Helpers::default();
        loop {
            let message = connection.next_message().await?;
            if message.get("id").is_some() {
                connection.answer_server_request(&message).await?;
                continue;
            }
            let params = &message["params"];
            let method = message["method"].as_str().unwrap_or("");
            for update in helpers.read(method, params, &thread_id) {
                report(Event::Helper(update));
            }
            // What a helper does or answers is not the agent's, and its end is not the agent's end.
            if params["threadId"].as_str().is_some_and(|thread| thread != thread_id) {
                continue;
            }
            match method {
                "item/started" => {
                    if let Some(line) = describe_item(&params["item"]).filter(|_| params["item"]["type"] != "agentMessage") {
                        report(Event::Activity(line));
                    }
                }
                "item/completed" => {
                    if let Some(line) = describe_failure(&params["item"]) {
                        report(Event::Activity(line));
                    }
                    if params["item"]["type"] == "agentMessage" {
                        final_text = params["item"]["text"].as_str().unwrap_or("").to_string();
                        if let Some(line) = describe_item(&params["item"]) {
                            report(Event::Activity(line));
                        }
                    }
                }
                // A resumed thread can first report where its earlier turns left it.
                "thread/tokenUsage/updated" if !params["turnId"].is_string() || !turn_id.is_string() || params["turnId"] == turn_id => usage.update(&params["tokenUsage"]),
                "error" => {
                    if let Some(text) = params["error"]["message"].as_str() {
                        report(Event::Activity(format!("error: {text}")));
                    }
                }
                "turn/completed" => {
                    let turn = &params["turn"];
                    let success = turn["status"].as_str() == Some("completed");
                    if !success && final_text.is_empty() {
                        final_text = turn["error"]["message"].as_str().unwrap_or("The turn did not complete.").to_string();
                    }
                    report(Event::Result {
                        success,
                        text: final_text,
                        input_tokens: usage.input_tokens,
                        output_tokens: usage.output_tokens,
                        cost_usd: 0.0,
                        requests: 1,
                    });
                    return Ok(());
                }
                _ => {}
            }
        }
    };
    // Stop works from the start, also while Codex is still getting ready.
    let outcome = tokio::select! {
        outcome = turn => outcome,
        _ = &mut stop => Err("stopped".to_string()),
    };

    drop(tree);
    let _ = child.kill().await;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_become_short_activity_lines() {
        assert_eq!(describe_item(&json!({ "type": "commandExecution", "command": "cmake --build build" })).as_deref(), Some("$ cmake --build build"));
        assert_eq!(
            describe_item(&json!({ "type": "fileChange", "changes": [{ "path": "src/a.cpp" }, { "path": "src/b.hpp" }] })).as_deref(),
            Some("edit src/a.cpp, src/b.hpp")
        );
        assert_eq!(describe_item(&json!({ "type": "reasoning" })), None);
    }

    #[test]
    fn a_turns_tokens_are_not_the_whole_threads() {
        let usage = |total: (u64, u64), last: (u64, u64)| {
            json!({ "total": { "inputTokens": total.0, "outputTokens": total.1 }, "last": { "inputTokens": last.0, "outputTokens": last.1 } })
        };
        let mut first = TurnUsage::default();
        first.update(&usage((10_000, 500), (10_000, 500)));
        first.update(&usage((32_000, 900), (22_000, 400)));
        assert_eq!((first.input_tokens, first.output_tokens), (32_000, 900));
        // The second turn goes on from 32000: it used 5000 more, in two requests.
        let mut second = TurnUsage::default();
        second.update(&usage((34_000, 950), (2_000, 50)));
        second.update(&usage((34_000, 950), (2_000, 50))); // reported twice
        second.update(&usage((37_000, 1_000), (3_000, 50)));
        assert_eq!((second.input_tokens, second.output_tokens), (5_000, 100));
    }

    /// A stand-in for `codex app-server`, in Python.
    #[cfg(unix)]
    fn fake_codex(name: &str, script: &str) -> (PathBuf, Run) {
        use std::os::unix::fs::PermissionsExt;
        let directory = std::env::temp_dir().join(format!("agentcode_codex_{name}_{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let cli = directory.join("codex");
        std::fs::write(&cli, format!("#!/usr/bin/env python3\nimport json, subprocess, sys, time\ndef say(message): print(json.dumps(message), flush=True)\n{script}")).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let provider = Provider::Local { base_url: "http://localhost:1/v1".into() };
        let job = Run { cli, provider, model: "m".into(), prompt: "hi".into(), directory: directory.clone(), plan_only: false, thread_id: Some("thread-1".into()), instructions: String::new(), override_instructions: None };
        (directory, job)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_works_while_codex_is_starting() {
        use crate::process::tests::{is_running, wait_for_pid};
        if crate::toolchain::find_tool("python3").is_none() {
            return;
        }
        // It starts a program of its own and never answers "initialize".
        let (directory, job) = fake_codex("starting", "child = subprocess.Popen(['sleep', '61'])\nopen('pid', 'w').write(f'{child.pid}\\n')\ntime.sleep(60)\n");
        let (stop_sender, stop_receiver) = oneshot::channel();
        let running = tokio::spawn(async move { run(job, stop_receiver, |_| {}).await });
        let pid = wait_for_pid(&directory.join("pid")).await;
        stop_sender.send(()).unwrap();
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(5), running).await.expect("Stop had no effect").unwrap();
        assert_eq!(outcome, Err("stopped".to_string()));
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!is_running(&pid), "what the agent started went on");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_resumed_thread_reports_only_the_new_turn() {
        if crate::toolchain::find_tool("python3").is_none() {
            return;
        }
        let script = r#"
def usage(turn, total, last): say({"method": "thread/tokenUsage/updated", "params": {"turnId": turn, "tokenUsage": {"total": {"inputTokens": total, "outputTokens": 10}, "last": {"inputTokens": last, "outputTokens": 5}}}})
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize": say({"id": request["id"], "result": {}})
    elif method == "thread/resume": say({"id": request["id"], "result": {"thread": {"id": "thread-1"}}})
    elif method == "turn/start":
        say({"id": request["id"], "result": {"turn": {"id": "turn-2"}}})
        usage("turn-1", 32000, 22000)
        usage("turn-2", 34000, 2000)
        usage("turn-2", 37000, 3000)
        say({"method": "item/completed", "params": {"item": {"type": "agentMessage", "text": "Done."}}})
        say({"method": "turn/completed", "params": {"turn": {"id": "turn-2", "status": "completed"}}})
"#;
        let (directory, job) = fake_codex("usage", script);
        let (_keep, stop_receiver) = oneshot::channel();
        let mut result = None;
        run(job, stop_receiver, |event| {
            if let Event::Result { success, text, input_tokens, output_tokens, .. } = event {
                result = Some((success, text, input_tokens, output_tokens));
            }
        })
        .await
        .unwrap();
        assert_eq!(result, Some((true, "Done.".to_string(), 5_000, 5)));
        let _ = std::fs::remove_dir_all(directory);
    }

    /// The events of codex-cli 0.172 for one helper, with its older and its newer way to start one.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_helper_that_finishes_does_not_end_the_agent() {
        if crate::toolchain::find_tool("python3").is_none() {
            return;
        }
        let script = r#"
def item(method, thread, **item): say({"method": f"item/{method}", "params": {"threadId": thread, "item": item}})
def usage(thread, total, last): say({"method": "thread/tokenUsage/updated", "params": {"threadId": thread, "turnId": "turn-2" if thread == "thread-1" else "x", "tokenUsage": {"total": {"inputTokens": total, "outputTokens": 10}, "last": {"inputTokens": last, "outputTokens": 10}}}})
def turn(method, thread, **turn): say({"method": f"turn/{method}", "params": {"threadId": thread, "turn": turn}})
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize": say({"id": request["id"], "result": {}})
    elif method == "thread/resume": say({"id": request["id"], "result": {"thread": {"id": "thread-1"}}})
    elif method == "turn/start":
        say({"id": request["id"], "result": {"turn": {"id": "turn-2"}}})
        item("started", "thread-1", type="collabAgentToolCall", tool="spawnAgent", senderThreadId="thread-1", receiverThreadIds=[], prompt="Check a.txt\nand say how it is", model="")
        turn("started", "child-1", id="x")
        item("completed", "thread-1", type="collabAgentToolCall", tool="spawnAgent", senderThreadId="thread-1", receiverThreadIds=["child-1"], prompt="Check a.txt\nand say how it is", model="gpt-5.5")
        item("started", "child-1", type="subAgentActivity", kind="started", agentThreadId="child-2", agentPath="/root/check_git", model="gpt-5.5")
        item("started", "child-1", type="commandExecution", command="cat a.txt")
        usage("child-1", 4000, 4000)
        item("completed", "child-1", type="agentMessage", text="Helper says fine.")
        turn("completed", "child-1", id="x", status="completed")
        turn("completed", "child-2", id="x", status="failed", error={"message": "No git here."})
        usage("thread-1", 9000, 1000)
        item("completed", "thread-1", type="agentMessage", text="All checked.")
        turn("completed", "thread-1", id="turn-2", status="completed")
"#;
        let (directory, job) = fake_codex("helpers", script);
        let (_keep, stop_receiver) = oneshot::channel();
        let (mut result, mut steps, mut updates) = (None, Vec::new(), Vec::new());
        run(job, stop_receiver, |event| match event {
            Event::Result { success, text, input_tokens, .. } => result = Some((success, text, input_tokens)),
            Event::Activity(line) => steps.push(line),
            Event::Helper(update) => updates.push(update),
            Event::Thread(_) => {}
        })
        .await
        .unwrap();
        let _ = std::fs::remove_dir_all(directory);
        assert_eq!(result, Some((true, "All checked.".to_string(), 1_000)));
        assert_eq!(steps, ["helper: Check a.txt", "All checked."], "the helper's steps are its own");
        let last = |id: &str, field: fn(&Update) -> Option<String>| updates.iter().filter(|update| update.id == id).filter_map(field).next_back();
        assert_eq!(last("child-1", |update| update.task.clone()).as_deref(), Some("Check a.txt"));
        assert_eq!(last("child-1", |update| update.answer.clone()).as_deref(), Some("Helper says fine."));
        assert_eq!(last("child-1", |update| update.tokens.map(|tokens| tokens.to_string())).as_deref(), Some("4010"));
        assert_eq!(last("child-1", |update| update.status.map(|status| format!("{status:?}"))).as_deref(), Some("Done"));
        assert!(updates.iter().any(|update| update.step.as_deref() == Some("$ cat a.txt")));
        assert_eq!(updates.iter().filter(|update| update.id == "child-1" && update.started_at.is_some()).count(), 1, "it starts once");
        let second = updates.iter().find(|update| update.id == "child-2").unwrap();
        assert_eq!((second.parent.as_deref(), second.name.as_deref()), (Some("child-1"), Some("check_git")));
        assert_eq!(last("child-2", |update| update.answer.clone()).as_deref(), Some("No git here."));
    }

    #[test]
    fn failed_commands_and_edits_get_a_line() {
        let failed = json!({ "type": "commandExecution", "command": "python heapsort.py", "status": "failed", "exitCode": 1, "aggregatedOutput": "\n  File \"heapsort.py\", line 3\nSyntaxError" });
        assert_eq!(describe_failure(&failed).as_deref(), Some("failed (exit 1): File \"heapsort.py\", line 3"));
        assert_eq!(describe_failure(&json!({ "type": "commandExecution", "status": "completed", "exitCode": 2 })).as_deref(), Some("failed (exit 2)"));
        assert_eq!(describe_failure(&json!({ "type": "commandExecution", "status": "declined" })), None, "declined, not failed");
        assert_eq!(describe_failure(&json!({ "type": "commandExecution", "status": "completed", "exitCode": 0, "aggregatedOutput": "ok" })), None);
        assert_eq!(describe_failure(&json!({ "type": "fileChange", "status": "failed", "changes": [{ "path": "heapsort.py" }] })).as_deref(), Some("failed: edit heapsort.py"));
        assert_eq!(describe_failure(&json!({ "type": "fileChange", "status": "completed", "changes": [] })), None);
    }

    #[test]
    fn a_local_server_is_a_provider_without_a_key() {
        let settings = provider_settings(&Provider::Local { base_url: "http://localhost:11434/v1".into() });
        assert!(settings.contains(&"model_provider=\"agentcode_local\"".to_string()));
        assert!(settings.contains(&"model_providers.agentcode_local.base_url=\"http://localhost:11434/v1\"".to_string()));
        assert!(settings.contains(&"model_providers.agentcode_local.wire_api=\"responses\"".to_string()));
        assert!(!settings.iter().any(|setting| setting.contains("env_key")), "no key is sent to a local server");
        assert_eq!(toml_string(r#"a"b\c"#), r#""a\"b\\c""#);

        let chatgpt = provider_settings(&Provider::ChatGpt { access_token: "token".into() });
        assert!(chatgpt.contains(&"model_providers.openai_chatgpt_plan.env_key=\"ACCESS_TOKEN\"".to_string()));
        assert!(!chatgpt.iter().any(|setting| setting.contains("token")), "the token goes in the environment, not the arguments");
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;

    /// Needs the Codex CLI on PATH and a server that answers OpenAI's Responses API at
    /// AGENTCODE_LOCAL_SERVER (Ollama, LM Studio, or a stand-in): one turn on an open-source model.
    #[tokio::test]
    #[ignore]
    async fn a_turn_on_a_local_model_with_real_codex() {
        let (Ok(cli), Ok(server)) = (resolve_cli(None), std::env::var("AGENTCODE_LOCAL_SERVER")) else { return };
        let model = std::env::var("AGENTCODE_LOCAL_MODEL").unwrap_or_else(|_| "qwen3-coder:30b".into());
        let directory = std::env::temp_dir().join(format!("agentcode_local_{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let (_stop_sender, stop_receiver) = oneshot::channel();
        let job = Run { cli, provider: Provider::Local { base_url: crate::local_models::server_url(&server).unwrap() }, model, prompt: "say hi".into(), directory: directory.clone(), plan_only: true, thread_id: None, instructions: String::new(), override_instructions: None };
        let mut result = None;
        let mut thread = None;
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(120), run(job, stop_receiver, |event| match event {
            Event::Result { success, text, input_tokens, output_tokens, .. } => result = Some((success, text, input_tokens, output_tokens)),
            Event::Thread(id) => thread = Some(id),
            Event::Activity(line) => println!("activity: {line}"),
            Event::Helper(helper) => println!("helper: {helper:?}"),
        }))
        .await
        .expect("the turn did not finish in time");
        let _ = std::fs::remove_dir_all(&directory);
        outcome.unwrap();
        println!("thread {thread:?}, result {result:?}");
        let (success, text, _, _) = result.expect("no result");
        assert!(success, "{text}");
        assert!(!text.is_empty());
    }

    /// Needs the Codex CLI on PATH. Uses a fake token, so the turn cannot succeed:
    /// this checks the handshake, the thread/turn requests and that stopping works.
    #[tokio::test]
    #[ignore]
    async fn handshake_and_stop_with_real_codex() {
        let Ok(cli) = resolve_cli(None) else { return };
        let directory = std::env::temp_dir();
        let (stop_sender, stop_receiver) = oneshot::channel();
        let job = Run { cli, provider: Provider::ChatGpt { access_token: "invalid".into() }, model: "gpt-5.5".into(), prompt: "say hi".into(), directory, plan_only: true, thread_id: None, instructions: String::new(), override_instructions: None };
        let stopper = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
            let _ = stop_sender.send(());
        });
        let mut events = Vec::new();
        let outcome = run(job, stop_receiver, |event| {
            if let Event::Activity(line) = event {
                events.push(line);
            }
        })
        .await;
        stopper.abort();
        println!("outcome: {outcome:?}, activity: {events:?}");
        assert!(matches!(outcome, Err(ref error) if error == "stopped") || outcome.is_ok());
    }
}
