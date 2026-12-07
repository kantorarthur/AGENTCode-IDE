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

use serde_json::{json, Value};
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

/// What the runner reports back to the agent manager.
/// What a Codex or OpenCode turn reports.
#[derive(Debug)]
pub enum Event {
    Activity(String),
    /// The conversation's id, to continue it with the next message.
    Thread(String),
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

pub async fn run(job: Run, mut stop: oneshot::Receiver<()>, mut report: impl FnMut(Event)) -> Result<(), String> {
    let mut child: Child = command(&job.cli, &job.directory, &job.provider)
        .spawn()
        .map_err(|error| format!("Cannot start Codex: {error}"))?;
    let stdin = child.stdin.take().ok_or("Codex has no stdin")?;
    let stdout = child.stdout.take().ok_or("Codex has no stdout")?;
    let mut connection = Connection {
        stdin,
        lines: BufReader::new(stdout).lines(),
        next_id: 0,
    };

    let outcome = async {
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

        connection
            .request("turn/start", json!({ "threadId": thread_id, "input": [{ "type": "text", "text": job.prompt, "text_elements": [] }] }))
            .await?;

        let mut final_text = String::new();
        let mut input_tokens = 0;
        let mut output_tokens = 0;
        loop {
            let message = tokio::select! {
                message = connection.next_message() => message?,
                _ = &mut stop => return Err("stopped".to_string()),
            };
            if message.get("id").is_some() {
                connection.answer_server_request(&message).await?;
                continue;
            }
            let params = &message["params"];
            match message["method"].as_str().unwrap_or("") {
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
                "thread/tokenUsage/updated" => {
                    let total = &params["tokenUsage"]["total"];
                    input_tokens = total["inputTokens"].as_u64().unwrap_or(input_tokens);
                    output_tokens = total["outputTokens"].as_u64().unwrap_or(output_tokens);
                }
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
                        input_tokens,
                        output_tokens,
                        cost_usd: 0.0,
                        requests: 1,
                    });
                    return Ok(());
                }
                _ => {}
            }
        }
    }
    .await;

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
