//! Runs an agent through OpenCode (opencode.ai), the open-source coding agent, for the models
//! Codex cannot reach: open-source models hosted by OpenRouter (DeepSeek, Qwen, Kimi, GLM...),
//! DeepSeek, Gemini and Mistral, each with the user's own API key.
//!
//! `opencode run --format json` reads the message on stdin and prints one JSON event per line.
//! AGENTCode's settings go in OPENCODE_CONFIG_CONTENT, so the user's own OpenCode settings and
//! files are not changed: two agents of its own with their permissions, and the skills (or a
//! reviewer's instructions) as an instructions file. The key goes in the service's environment
//! variable, read from the operating system's credential store.
//!
//! OpenCode has no sandbox like Codex's: shell commands run with the user's rights. So agents may
//! not read or edit outside their worktree, may not push, and in plan-only runs (Predict, reviews)
//! may neither edit nor run commands.

use crate::codex_agent::Event;
use crate::helpers::{answer, Status, Update};
use crate::{process, secrets};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

pub const PROVIDER: &str = "opencode";

/// A service whose models OpenCode runs with the user's API key.
pub struct Service {
    /// OpenCode's provider id, the first part of a model id ("openrouter/qwen/qwen3-coder").
    pub id: &'static str,
    pub name: &'static str,
    /// The environment variable OpenCode reads the key from.
    env: &'static str,
}

/// OpenRouter first: it hosts the open-source models.
pub const SERVICES: &[Service] = &[
    Service { id: "openrouter", name: "OpenRouter", env: "OPENROUTER_API_KEY" },
    Service { id: "deepseek", name: "DeepSeek", env: "DEEPSEEK_API_KEY" },
    Service { id: "google", name: "Gemini", env: "GOOGLE_GENERATIVE_AI_API_KEY" },
    Service { id: "mistral", name: "Mistral", env: "MISTRAL_API_KEY" },
];

/// OpenRouter lists hundreds of models; these families publish their weights, so these are the
/// ones offered (a family can also have closed models, such as Qwen's Max).
const OPEN_FAMILIES: &[&str] = &[
    "deepseek/", "qwen/", "moonshotai/", "z-ai/", "meta-llama/", "mistralai/", "minimax/", "nvidia/", "openai/gpt-oss", "google/gemma", "xiaomi/", "ibm-granite/", "inclusionai/",
];

pub fn service(id: &str) -> Result<&'static Service, String> {
    SERVICES.iter().find(|service| service.id == id).ok_or_else(|| format!("Unknown service {id}"))
}

/// The credential store's name for a service's key.
fn secret_name(service: &Service) -> String {
    format!("opencode-{}", service.id)
}

pub fn set_key(service_id: &str, key: &str) -> Result<(), String> {
    secrets::set_api_key(&secret_name(service(service_id)?), key)
}

pub fn delete_key(service_id: &str) -> Result<(), String> {
    secrets::delete_api_key(&secret_name(service(service_id)?))
}

fn key(service: &Service) -> Option<String> {
    secrets::get_api_key(&secret_name(service)).ok().flatten()
}

/// The services that have a key.
pub fn connected() -> Vec<&'static str> {
    SERVICES.iter().filter(|service| key(service).is_some()).map(|service| service.id).collect()
}

/// The user's `opencode` first, then AGENTCode's own copy (Settings installs it).
pub fn resolve_cli(cli_path: Option<&str>) -> Result<PathBuf, String> {
    if let Some(path) = cli_path.filter(|path| !path.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }
    crate::toolchain::find_tool("opencode").ok_or_else(|| "OpenCode is not installed. Install it in Settings > Agents.".to_string())
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    /// OpenCode's id: "<service>/<model>".
    pub id: String,
    pub name: String,
    pub service: String,
    /// Dollars per million tokens.
    pub input_cost: f64,
    pub output_cost: f64,
    pub context: u64,
    pub released: String,
}

fn command(cli: &Path) -> Command {
    let mut command = Command::new(cli);
    command.env("OPENCODE_DISABLE_AUTOUPDATE", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// The models of every service with a key, from OpenCode's catalog (models.dev): those that can
/// call tools, newest first, with their prices.
pub async fn models(cli: &Path) -> Result<Vec<Model>, String> {
    let jobs = SERVICES.iter().filter_map(|service| key(service).map(|key| (service, key))).map(|(service, key)| async move {
        let mut command = command(cli);
        command.args(["models", service.id, "--verbose"]).env(service.env, key);
        let output = tokio::time::timeout(Duration::from_secs(90), command.output()).await;
        match output {
            Ok(Ok(output)) => Ok(parse_models(&String::from_utf8_lossy(&output.stdout), service.id)),
            Ok(Err(error)) => Err(format!("Cannot start OpenCode: {error}")),
            Err(_) => Err("OpenCode did not list its models in time".to_string()),
        }
    });
    let mut all = Vec::new();
    for result in futures_util::future::join_all(jobs).await {
        all.extend(result?);
    }
    Ok(all)
}

/// `opencode models <service> --verbose` prints each model's id on a line, then its details as
/// a JSON object over several lines.
fn parse_models(text: &str, service: &str) -> Vec<Model> {
    let mut models = Vec::new();
    let mut object: Option<String> = None;
    for line in text.lines() {
        match object.as_mut() {
            None if line.starts_with('{') => object = Some(format!("{line}\n")),
            None => {}
            Some(buffer) => {
                buffer.push_str(line);
                buffer.push('\n');
                if line.starts_with('}') {
                    if let Ok(value) = serde_json::from_str::<Value>(buffer) {
                        models.extend(model(&value, service));
                    }
                    object = None;
                }
            }
        }
    }
    models.sort_by(|a, b| b.released.cmp(&a.released).then(a.id.cmp(&b.id)));
    models
}

fn model(value: &Value, service: &str) -> Option<Model> {
    let id = value["id"].as_str()?;
    let usable = value["capabilities"]["toolcall"].as_bool() == Some(true) && value["capabilities"]["output"]["text"].as_bool() != Some(false) && value["status"].as_str().is_none_or(|status| status == "active");
    if !usable || (service == "openrouter" && !OPEN_FAMILIES.iter().any(|family| id.starts_with(family))) {
        return None;
    }
    Some(Model {
        id: format!("{service}/{id}"),
        name: value["name"].as_str().unwrap_or(id).to_string(),
        service: service.to_string(),
        input_cost: value["cost"]["input"].as_f64().unwrap_or(0.0),
        output_cost: value["cost"]["output"].as_f64().unwrap_or(0.0),
        context: value["limit"]["context"].as_u64().unwrap_or(0),
        released: value["release_date"].as_str().unwrap_or("").to_string(),
    })
}

pub struct Run {
    pub cli: PathBuf,
    /// "<service>/<model>".
    pub model: String,
    pub prompt: String,
    pub directory: PathBuf,
    pub plan_only: bool,
    /// OpenCode's session id, to continue the conversation.
    pub session_id: Option<String>,
    /// The agent's skills.
    pub instructions: String,
    /// A reviewer's instructions, in place of the skills.
    pub override_instructions: Option<String>,
}

/// AGENTCode's OpenCode settings for a run. Every agent, OpenCode's helpers included, may not
/// leave the worktree or push; the plan-only agent may not edit, run commands or start helpers.
/// `doom_loop` (the same call over and over) is refused rather than asked about, since nobody
/// can answer.
fn config(instructions: Option<&Path>) -> Value {
    let mut config = json!({
        "share": "disabled",
        "autoupdate": false,
        "permission": {
            "external_directory": "deny",
            "bash": { "git push": "deny", "git push *": "deny" },
        },
        "agent": {
            "agentcode": {
                "mode": "primary",
                "description": "An AGENTCode agent working in its own git worktree",
                "permission": { "doom_loop": "deny" },
            },
            "agentcode-plan": {
                "mode": "primary",
                "description": "An AGENTCode agent that only reads and plans",
                "permission": { "edit": "deny", "bash": "deny", "task": "deny", "doom_loop": "deny" },
            },
        },
    });
    if let Some(path) = instructions {
        config["instructions"] = json!([path.to_string_lossy()]);
    }
    config
}

/// OpenCode takes its project folder from PWD when it is set, not from the folder it was started
/// in, so both are set (and --dir after `run`, below).
fn in_directory(command: &mut Command, directory: &Path) {
    command.current_dir(directory).env("PWD", directory);
}

const PLAN_ONLY_INSTRUCTIONS: &str = "Do not change any file and do not run commands. Read what you need, then answer with the plan: which files you would change and how, step by step.";

/// One turn. `report` gets the session id, a line per step and the result.
pub async fn run(job: Run, mut stop: oneshot::Receiver<()>, mut report: impl FnMut(Event)) -> Result<(), String> {
    let service_id = job.model.split('/').next().unwrap_or("");
    let service = service(service_id)?;
    let key = key(service).ok_or_else(|| format!("Add your {} key in Settings > Agents first", service.name))?;

    let mut instructions = job.override_instructions.clone().unwrap_or_else(|| job.instructions.clone());
    if job.plan_only && job.override_instructions.is_none() {
        instructions = format!("{PLAN_ONLY_INSTRUCTIONS}\n\n{instructions}");
    }
    let file = (!instructions.trim().is_empty()).then(|| std::env::temp_dir().join(format!("agentcode-opencode-{}.md", uuid::Uuid::new_v4())));
    if let Some(file) = &file {
        std::fs::write(file, &instructions).map_err(|error| format!("Cannot write the agent's instructions: {error}"))?;
    }

    let mut command = command(&job.cli);
    in_directory(&mut command, &job.directory);
    command
        .args(["run", "--format", "json", "--agent", if job.plan_only { "agentcode-plan" } else { "agentcode" }, "--model", &job.model])
        .env("OPENCODE_CONFIG_CONTENT", config(file.as_deref()).to_string())
        .env(service.env, key)
        .stdin(Stdio::piped());
    command.arg("--dir").arg(&job.directory);
    if let Some(session) = &job.session_id {
        command.args(["--session", session]);
    }
    let outcome = turn(command, &job, &mut stop, &mut report).await;
    if let Some(file) = &file {
        let _ = std::fs::remove_file(file);
    }
    outcome
}

async fn turn(mut command: Command, job: &Run, stop: &mut oneshot::Receiver<()>, report: &mut impl FnMut(Event)) -> Result<(), String> {
    process::own_tree(&mut command);
    let mut child = command.spawn().map_err(|error| format!("Cannot start OpenCode: {error}"))?;
    // Returning before `finished` stops it with everything it started.
    let tree = process::Tree::of(&child);
    let mut stdin = child.stdin.take().ok_or("OpenCode has no stdin")?;
    stdin.write_all(job.prompt.as_bytes()).await.map_err(|error| error.to_string())?;
    drop(stdin);
    let stdout = child.stdout.take().ok_or("OpenCode has no stdout")?;
    let mut lines = BufReader::new(stdout).lines();

    let mut state = TurnState { directory: job.directory.clone(), ..TurnState::default() };
    loop {
        tokio::select! {
            _ = &mut *stop => return Err("stopped".to_string()),
            line = lines.next_line() => match line.map_err(|error| error.to_string())? {
                Some(line) => state.read(&line, report),
                None => break,
            }
        }
    }
    let status = child.wait().await.map_err(|error| error.to_string())?;
    tree.finished();
    let success = status.success() && state.error.is_none();
    let text = match (&state.error, state.text.is_empty()) {
        (Some(error), _) => error.clone(),
        (None, true) if !success => "OpenCode stopped without an answer.".to_string(),
        _ => state.text.clone(),
    };
    report(Event::Result { success, text, input_tokens: state.input_tokens, output_tokens: state.output_tokens, cost_usd: state.cost, requests: state.steps.max(1) });
    Ok(())
}

/// A helper, from the `task` tool. OpenCode tells of it once it has finished, not while it works.
fn describe_helper(part: &Value) -> Option<Update> {
    if part["tool"] != "task" {
        return None;
    }
    let state = &part["state"];
    let status = match state["status"].as_str()? {
        "completed" => Status::Done,
        "error" => Status::Failed,
        _ => return None,
    };
    let id = state["metadata"]["sessionId"].as_str().or(part["callID"].as_str())?;
    let text = |key: &str| state["input"][key].as_str().map(str::to_string);
    let model = &state["metadata"]["model"];
    // The answer comes inside <task_result>.
    let output = state["output"].as_str().or(state["error"].as_str()).unwrap_or("");
    let result = output.split_once("<task_result>").map_or(output, |(_, rest)| rest.split("</task_result>").next().unwrap_or(rest));
    Some(Update {
        name: text("subagent_type"),
        task: text("description"),
        prompt: text("prompt"),
        model: model["modelID"].as_str().map(|name| format!("{}/{name}", model["providerID"].as_str().unwrap_or("opencode"))),
        started_at: state["time"]["start"].as_u64(),
        ended_at: state["time"]["end"].as_u64(),
        answer: answer(result),
        ..Update::ended(id, status)
    })
}

#[derive(Default)]
struct TurnState {
    directory: PathBuf,
    session_reported: bool,
    /// The last text the model wrote: its answer.
    text: String,
    input_tokens: u64,
    output_tokens: u64,
    cost: f64,
    /// Requests the model answered: one per step.
    steps: u32,
    error: Option<String>,
}

impl TurnState {
    fn read(&mut self, line: &str, report: &mut impl FnMut(Event)) {
        let Ok(event) = serde_json::from_str::<Value>(line) else { return };
        if !self.session_reported {
            if let Some(session) = event["sessionID"].as_str() {
                self.session_reported = true;
                report(Event::Thread(session.to_string()));
            }
        }
        let part = &event["part"];
        match event["type"].as_str().unwrap_or("") {
            "text" => {
                let text = part["text"].as_str().unwrap_or("").trim();
                if !text.is_empty() {
                    if let Some(first) = text.lines().next() {
                        report(Event::Activity(first.chars().take(140).collect()));
                    }
                    self.text = text.to_string();
                }
            }
            "tool_use" => {
                for line in self.describe_tool(part) {
                    report(Event::Activity(line));
                }
                if let Some(helper) = describe_helper(part) {
                    report(Event::Helper(helper));
                }
            }
            "step_finish" => {
                let tokens = &part["tokens"];
                self.input_tokens += tokens["input"].as_u64().unwrap_or(0) + tokens["cache"]["read"].as_u64().unwrap_or(0);
                self.output_tokens += tokens["output"].as_u64().unwrap_or(0) + tokens["reasoning"].as_u64().unwrap_or(0);
                self.cost += part["cost"].as_f64().unwrap_or(0.0);
                self.steps += 1;
            }
            "error" => {
                let error = &event["error"];
                let message = error["data"]["message"].as_str().or(error["message"].as_str()).or(error["name"].as_str()).unwrap_or("OpenCode reported an error");
                report(Event::Activity(format!("error: {message}")));
                self.error = Some(message.to_string());
            }
            _ => {}
        }
    }

    /// A step line for a tool call, and a "failed" line when it failed (as Codex's are).
    fn describe_tool(&self, part: &Value) -> Vec<String> {
        let state = &part["state"];
        let input = &state["input"];
        let path = |key: &str| {
            let given = input[key].as_str().unwrap_or("");
            Path::new(given).strip_prefix(&self.directory).map(|relative| relative.to_string_lossy().replace('\\', "/")).unwrap_or_else(|_| given.to_string())
        };
        let mut lines = Vec::new();
        let step = match part["tool"].as_str().unwrap_or("") {
            "bash" => Some(format!("$ {}", input["command"].as_str().unwrap_or(""))),
            "edit" | "write" | "patch" | "multiedit" => Some(format!("edit {}", path("filePath"))),
            "read" => Some(format!("Read {}", path("filePath"))),
            "grep" | "glob" => Some(format!("Grep {}", input["pattern"].as_str().unwrap_or(""))),
            "list" => Some(format!("LS {}", path("path"))),
            "webfetch" => Some(format!("fetch {}", input["url"].as_str().unwrap_or(""))),
            "task" => Some(format!("helper: {}", input["description"].as_str().unwrap_or(""))),
            _ => None,
        };
        lines.extend(step);
        if state["status"] == "error" {
            let error = state["error"].as_str().unwrap_or("the tool failed");
            lines.push(format!("failed: {}", error.lines().next().unwrap_or("").chars().take(140).collect::<String>()));
        } else if let Some(code) = state["metadata"]["exit"].as_i64().filter(|code| *code != 0) {
            let output = state["output"].as_str().unwrap_or("");
            let first: String = output.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("").chars().take(140).collect();
            lines.push(if first.is_empty() { format!("failed (exit {code})") } else { format!("failed (exit {code}): {first}") });
        }
        lines
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_come_from_the_catalog() {
        let text = r#"openrouter/qwen/qwen3-coder
{
  "id": "qwen/qwen3-coder",
  "name": "Qwen3 Coder 480B A35B",
  "status": "active",
  "cost": { "input": 0.3, "output": 1 },
  "limit": { "context": 262144, "output": 65536 },
  "capabilities": { "toolcall": true, "output": { "text": true } },
  "release_date": "2025-07-22"
}
openrouter/anthropic/claude-sonnet-5.5
{
  "id": "anthropic/claude-sonnet-5.5",
  "name": "Claude Sonnet 5.5",
  "status": "active",
  "capabilities": { "toolcall": true, "output": { "text": true } }
}
openrouter/deepseek/deepseek-v4-pro
{
  "id": "deepseek/deepseek-v4-pro",
  "name": "DeepSeek V4 Pro",
  "cost": { "input": 0.9, "output": 1.5 },
  "limit": { "context": 1048576 },
  "capabilities": { "toolcall": true, "output": { "text": true } },
  "release_date": "2026-04-24"
}
openrouter/qwen/qwen3-embedding
{
  "id": "qwen/qwen3-embedding",
  "capabilities": { "toolcall": false, "output": { "text": true } }
}
"#;
        let models = parse_models(text, "openrouter");
        assert_eq!(models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), vec!["openrouter/deepseek/deepseek-v4-pro", "openrouter/qwen/qwen3-coder"], "open families with tools, newest first");
        assert_eq!(models[0], Model { id: "openrouter/deepseek/deepseek-v4-pro".into(), name: "DeepSeek V4 Pro".into(), service: "openrouter".into(), input_cost: 0.9, output_cost: 1.5, context: 1_048_576, released: "2026-04-24".into() });
        // Other services keep all their models.
        let gemini = "google/gemini-2.5-pro\n{\n  \"id\": \"gemini-2.5-pro\",\n  \"name\": \"Gemini 2.5 Pro\",\n  \"capabilities\": { \"toolcall\": true }\n}\n";
        assert_eq!(parse_models(gemini, "google")[0].id, "google/gemini-2.5-pro");
    }

    #[test]
    fn agents_stay_in_their_worktree_and_plans_change_nothing() {
        let config = config(Some(Path::new("/tmp/skills.md")));
        assert_eq!(config["permission"]["external_directory"], "deny");
        assert_eq!(config["permission"]["bash"]["git push *"], "deny");
        let plan = &config["agent"]["agentcode-plan"]["permission"];
        assert_eq!((plan["edit"].as_str(), plan["bash"].as_str(), plan["task"].as_str()), (Some("deny"), Some("deny"), Some("deny")));
        assert_eq!(config["agent"]["agentcode"]["permission"]["doom_loop"], "deny");
        assert_eq!(config["instructions"], json!(["/tmp/skills.md"]));
        assert_eq!(config["share"], "disabled");
    }

    #[test]
    fn events_become_steps_and_a_result() {
        let directory = PathBuf::from("/work/tree");
        let mut state = TurnState { directory: directory.clone(), ..TurnState::default() };
        let mut events = Vec::new();
        let lines = [
            r#"{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}"#,
            r#"{"type":"tool_use","sessionID":"ses_1","part":{"tool":"write","state":{"status":"completed","input":{"filePath":"/work/tree/heapsort.py","content":"x"}}}}"#,
            r#"{"type":"tool_use","sessionID":"ses_1","part":{"tool":"bash","state":{"status":"completed","input":{"command":"python3 heapsort.py"},"output":"\n  File \"heapsort.py\", line 1\nSyntaxError","metadata":{"exit":1}}}}"#,
            r#"{"type":"tool_use","sessionID":"ses_1","part":{"tool":"bash","state":{"status":"error","input":{"command":"git push"},"error":"The user rejected permission to use this specific tool call."}}}"#,
            r#"{"type":"step_finish","sessionID":"ses_1","part":{"tokens":{"input":500,"output":20,"reasoning":5,"cache":{"read":100,"write":0}},"cost":0.0012}}"#,
            r#"{"type":"text","sessionID":"ses_1","part":{"type":"text","text":"Done: heapsort.py sorts in place.\nIt is O(n log n)."}}"#,
            r#"{"type":"step_finish","sessionID":"ses_1","part":{"tokens":{"input":700,"output":30,"reasoning":0,"cache":{"read":0,"write":0}},"cost":0.002}}"#,
            "not json",
        ];
        for line in lines {
            state.read(line, &mut |event| events.push(event));
        }
        let steps: Vec<String> = events.iter().filter_map(|event| if let Event::Activity(line) = event { Some(line.clone()) } else { None }).collect();
        assert_eq!(
            steps,
            vec![
                "edit heapsort.py",
                "$ python3 heapsort.py",
                "failed (exit 1): File \"heapsort.py\", line 1",
                "$ git push",
                "failed: The user rejected permission to use this specific tool call.",
                "Done: heapsort.py sorts in place.",
            ]
        );
        assert!(matches!(&events[0], Event::Thread(id) if id == "ses_1"));
        assert_eq!(events.iter().filter(|event| matches!(event, Event::Thread(_))).count(), 1);
        assert_eq!(state.text, "Done: heapsort.py sorts in place.\nIt is O(n log n).");
        assert_eq!((state.input_tokens, state.output_tokens), (1300, 55));
        assert!((state.cost - 0.0032).abs() < 1e-9);
        assert_eq!(state.steps, 2);

        // A helper, as OpenCode 1.19 reports it once it has finished.
        events.clear();
        state.read(
            r#"{"type":"tool_use","sessionID":"ses_1","part":{"tool":"task","callID":"call_1","state":{"status":"completed","input":{"description":"Check a.txt","prompt":"Read a.txt","subagent_type":"general"},"output":"<task id=\"ses_2\" state=\"completed\">\n<task_result>\nLooks fine.\n</task_result>\n</task>","metadata":{"sessionId":"ses_2","model":{"modelID":"m1","providerID":"openrouter"}},"time":{"start":1000,"end":2700}}}}"#,
            &mut |event| events.push(event),
        );
        assert!(matches!(&events[0], Event::Activity(line) if line == "helper: Check a.txt"));
        let Event::Helper(helper) = &events[1] else { panic!("no helper in {events:?}") };
        assert_eq!((helper.id.as_str(), helper.name.as_deref(), helper.task.as_deref()), ("ses_2", Some("general"), Some("Check a.txt")));
        assert_eq!((helper.status, helper.started_at, helper.ended_at), (Some(Status::Done), Some(1000), Some(2700)));
        assert_eq!((helper.answer.as_deref(), helper.model.as_deref()), (Some("Looks fine."), Some("openrouter/m1")));

        state.read(r#"{"type":"error","sessionID":"ses_1","error":{"name":"APIError","data":{"message":"Cannot connect to API: ECONNREFUSED"}}}"#, &mut |event| events.push(event));
        assert_eq!(state.error.as_deref(), Some("Cannot connect to API: ECONNREFUSED"));
    }
}

/// Needs OpenCode (AGENTCODE_OPENCODE) and a stand-in model server answering OpenAI's Chat
/// Completions at AGENTCODE_OPENCODE_SERVER: one real turn, through a custom provider.
#[cfg(test)]
mod live_tests {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn a_turn_with_real_opencode() {
        let (Ok(cli), Ok(server)) = (std::env::var("AGENTCODE_OPENCODE"), std::env::var("AGENTCODE_OPENCODE_SERVER")) else { return };
        let directory = std::env::temp_dir().join(format!("agentcode_opencode_{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let mut config = config(None);
        config["provider"] = json!({ "fake": { "npm": "@ai-sdk/openai-compatible", "name": "Fake", "options": { "baseURL": server, "apiKey": "{env:FAKE_KEY}" }, "models": { "m1": { "name": "M1" } } } });
        let mut command = command(Path::new(&cli));
        in_directory(&mut command, &directory);
        command.args(["run", "--format", "json", "--agent", "agentcode", "--model", "fake/m1"]).arg("--dir").arg(&directory).env("OPENCODE_CONFIG_CONTENT", config.to_string()).env("FAKE_KEY", "secret").stdin(Stdio::piped());
        let job = Run { cli: PathBuf::from(&cli), model: "fake/m1".into(), prompt: "say hi".into(), directory: directory.clone(), plan_only: false, session_id: None, instructions: String::new(), override_instructions: None };
        let (_keep, mut stop) = oneshot::channel();
        let mut events = Vec::new();
        turn(command, &job, &mut stop, &mut |event| events.push(event)).await.unwrap();
        let _ = std::fs::remove_dir_all(&directory);
        println!("{events:?}");
        assert!(events.iter().any(|event| matches!(event, Event::Thread(_))));
        assert!(events.iter().any(|event| matches!(event, Event::Result { success: true, text, .. } if !text.is_empty())));
        // The stand-in asks for `python3 nothere.py`: it must run in the agent's folder.
        let expected = format!("{}/nothere.py", directory.display());
        assert!(events.iter().any(|event| matches!(event, Event::Activity(line) if line.contains(&expected))), "ran in the wrong folder");
    }
}
