//! The helpers an agent starts to do part of its work (sub-agents), as the agent tree shows them.
//!
//! Each CLI tells of them in its own way: Claude Code with `system/task_*` messages and with the
//! helpers' own messages marked by `parent_tool_use_id`, Codex with the events of other threads on
//! the same connection (codex_agent.rs), OpenCode with its `task` tool once the helper has finished
//! (opencode_agent.rs). All of them become an `Update` here, sent to the UI as a "helper" event.
//! No CLI says what one helper cost, only its tokens: the agent's cost covers its helpers.

use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

/// An answer longer than this is cut: the whole of it is in the agent's own answer or its files.
const ANSWER_LIMIT: usize = 6000;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Running,
    Done,
    Failed,
    Stopped,
}

/// What changed about one helper; what is None did not.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub id: String,
    /// The helper that started it; None when the agent did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// What kind of helper it is, or what the agent called it: "Explore", "check_tests".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Its task on one line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// Everything it was asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    /// What it does now: "Reading src/book.cpp".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    /// Milliseconds since 1970.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    /// What it told the agent, or why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

impl Update {
    pub fn of(id: &str) -> Self {
        Self { id: id.to_string(), ..Self::default() }
    }

    pub fn started(id: &str) -> Self {
        Self { status: Some(Status::Running), started_at: Some(now()), ..Self::of(id) }
    }

    pub fn ended(id: &str, status: Status) -> Self {
        Self { status: Some(status), ended_at: Some(now()), ..Self::of(id) }
    }
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

/// The first line that says something, cut to fit a row.
pub fn first_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(140).collect())
}

pub fn answer(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.chars().take(ANSWER_LIMIT).collect())
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts.iter().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// True for a message a helper wrote or was sent, not the agent.
pub fn is_from_helper(message: &Value) -> bool {
    message["parent_tool_use_id"].is_string()
}

/// Reads Claude's stream for helpers. One is known by the `Agent` call that started it; its task id
/// (from task_started) stands for the same helper, also when the agent writes to it again.
#[derive(Default)]
pub struct ClaudeHelpers {
    /// Helpers seen, by the call that started them.
    calls: HashSet<String>,
    /// Which call a task belongs to.
    tasks: HashMap<String, String>,
}

impl ClaudeHelpers {
    /// What a message says about helpers.
    pub fn read(&mut self, message: &Value) -> Vec<Update> {
        match message["type"].as_str() {
            Some("system") => self.read_task(message).into_iter().collect(),
            Some("assistant") => self.read_assistant(message),
            Some("user") => self.read_results(message),
            _ => Vec::new(),
        }
    }

    fn id_of(&self, message: &Value) -> Option<String> {
        let task = message["task_id"].as_str().or(message["agent_id"].as_str());
        let call = message["parent_tool_use_id"].as_str().or(message["tool_use_id"].as_str());
        task.and_then(|task| self.tasks.get(task).cloned()).or_else(|| call.filter(|call| self.calls.contains(*call)).map(str::to_string))
    }

    /// `system` messages: task_started, task_progress, task_updated and task_notification. The same
    /// ones tell of commands in the background, which are not helpers.
    fn read_task(&mut self, message: &Value) -> Option<Update> {
        let subtype = message["subtype"].as_str()?;
        if subtype == "task_started" {
            let task = message["task_id"].as_str()?;
            if !message["subagent_type"].is_string() && message["task_type"] != "local_agent" {
                return None;
            }
            let id = self.id_of(message).unwrap_or_else(|| message["tool_use_id"].as_str().unwrap_or(task).to_string());
            self.calls.insert(id.clone());
            self.tasks.insert(task.to_string(), id.clone());
            let text = |key: &str| message[key].as_str().map(str::to_string);
            return Some(Update {
                parent: message["parent_task_id"].as_str().and_then(|parent| self.tasks.get(parent).cloned()),
                name: text("subagent_type"),
                task: text("description"),
                prompt: text("prompt"),
                ..Update::started(&id)
            });
        }
        let id = self.id_of(message)?;
        let tokens = message["usage"]["total_tokens"].as_u64();
        match subtype {
            "task_progress" => Some(Update { step: message["description"].as_str().map(str::to_string), tokens, ..Update::of(&id) }),
            "task_updated" => status_of(message["patch"]["status"].as_str()?).map(|status| Update::ended(&id, status)),
            "task_notification" => {
                let status = status_of(message["status"].as_str()?)?;
                Some(Update { tokens, answer: message["summary"].as_str().and_then(answer), ..Update::ended(&id, status) })
            }
            _ => None,
        }
    }

    fn read_assistant(&mut self, message: &Value) -> Vec<Update> {
        let from = is_from_helper(message).then(|| self.id_of(message)).flatten();
        let mut updates = Vec::new();
        for part in message["message"]["content"].as_array().into_iter().flatten() {
            let step = match part["type"].as_str() {
                // "Task" is what older versions call it.
                Some("tool_use") if part["name"] == "Agent" || part["name"] == "Task" => {
                    let Some(call) = part["id"].as_str() else { continue };
                    // Its task_started can come first.
                    if self.calls.insert(call.to_string()) {
                        let text = |key: &str| part["input"][key].as_str().map(str::to_string);
                        updates.push(Update { parent: from.clone(), name: text("subagent_type"), task: text("description"), prompt: text("prompt"), ..Update::started(call) });
                    }
                    None
                }
                // Newer versions describe a helper's steps themselves, in task_progress.
                Some("tool_use") if from.as_ref().is_some_and(|id| !self.has_task(id)) => crate::review::activity(message),
                Some("text") => part["text"].as_str().and_then(first_line),
                _ => None,
            };
            if let (Some(id), Some(step)) = (&from, step) {
                updates.push(Update { step: Some(step), ..Update::of(id) });
            }
        }
        if let (Some(id), Some(model)) = (&from, message["message"]["model"].as_str()) {
            match updates.iter_mut().find(|update| update.id == *id) {
                Some(update) => update.model = Some(model.to_string()),
                None => updates.push(Update { model: Some(model.to_string()), ..Update::of(id) }),
            }
        }
        updates
    }

    /// The answer to an `Agent` call. With tasks, the helper's end comes from its task (a helper in
    /// the background answers "launched" at once); without one, the call failed or this is an older
    /// version, and the answer is the helper's.
    fn read_results(&mut self, message: &Value) -> Vec<Update> {
        let mut updates = Vec::new();
        for part in message["message"]["content"].as_array().into_iter().flatten() {
            let Some(call) = part["tool_use_id"].as_str().filter(|call| self.calls.contains(*call)) else { continue };
            if self.has_task(call) {
                continue;
            }
            let failed = part["is_error"].as_bool().unwrap_or(false);
            let status = if failed { Status::Failed } else { Status::Done };
            updates.push(Update { answer: answer(&text_of(&part["content"])), ..Update::ended(call, status) });
        }
        updates
    }

    fn has_task(&self, id: &str) -> bool {
        self.tasks.values().any(|call| call == id)
    }
}

/// How a task ended; None while it goes on.
fn status_of(status: &str) -> Option<Status> {
    match status {
        "completed" => Some(Status::Done),
        "failed" | "error" => Some(Status::Failed),
        "killed" | "stopped" | "cancelled" | "canceled" | "interrupted" => Some(Status::Stopped),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The updates of a stream, applied in order as the UI does.
    fn helpers(messages: &[Value]) -> Vec<Update> {
        let mut reader = ClaudeHelpers::default();
        let mut all: Vec<Update> = Vec::new();
        for update in messages.iter().flat_map(|message| reader.read(message)) {
            let index = all.iter().position(|helper| helper.id == update.id).unwrap_or_else(|| {
                all.push(Update::of(&update.id));
                all.len() - 1
            });
            let helper = &mut all[index];
            macro_rules! apply { ($($field:ident),*) => { $(if update.$field.is_some() { helper.$field = update.$field; })* } }
            apply!(parent, name, task, prompt, model, status, step, tokens, started_at, ended_at, answer);
        }
        all
    }

    fn call(id: &str, kind: &str, task: &str, from: Option<(&str, &str)>) -> Value {
        json!({ "type": "assistant", "parent_tool_use_id": from.map(|(call, _)| call), "agent_id": from.map(|(_, task)| task),
            "message": { "model": "claude-sonnet-5-5", "content": [{ "type": "tool_use", "id": id, "name": "Agent", "input": { "description": task, "prompt": "Look closely.", "subagent_type": kind } }] } })
    }

    /// As Claude Code 2.1.357 sends them: one helper that starts another, one of a kind that does not exist.
    #[test]
    fn helpers_and_their_helpers_are_told_apart() {
        let all = helpers(&[
            call("call-1", "general-purpose", "Check the parser", None),
            json!({ "type": "system", "subtype": "task_started", "task_id": "t1", "tool_use_id": "call-1", "description": "Check the parser", "subagent_type": "general-purpose", "task_type": "local_agent", "prompt": "Look closely." }),
            call("call-2", "nope", "Guess", None),
            json!({ "type": "user", "parent_tool_use_id": null, "message": { "content": [{ "type": "tool_result", "tool_use_id": "call-2", "is_error": true, "content": "Agent type 'nope' not found." }] } }),
            json!({ "type": "system", "subtype": "task_progress", "task_id": "t1", "tool_use_id": "call-1", "description": "Check git", "usage": { "total_tokens": 1032 } }),
            call("call-3", "Explore", "Check git", Some(("call-1", "t1"))),
            json!({ "type": "system", "subtype": "task_started", "task_id": "t3", "tool_use_id": "call-3", "parent_task_id": "t1", "description": "Check git", "subagent_type": "Explore", "task_type": "local_agent" }),
            json!({ "type": "system", "subtype": "task_progress", "task_id": "t3", "tool_use_id": "call-3", "description": "Running git status", "usage": { "total_tokens": 900 } }),
            json!({ "type": "system", "subtype": "task_updated", "task_id": "t3", "patch": { "status": "completed", "end_time": 5 } }),
            json!({ "type": "system", "subtype": "task_notification", "task_id": "t3", "tool_use_id": "call-3", "status": "completed", "summary": "Clean.", "usage": { "total_tokens": 1100 } }),
            json!({ "type": "system", "subtype": "task_updated", "task_id": "t1", "patch": { "status": "failed" } }),
        ]);
        assert_eq!(all.iter().map(|helper| helper.id.as_str()).collect::<Vec<_>>(), ["call-1", "call-2", "call-3"]);
        assert_eq!((all[0].name.as_deref(), all[0].task.as_deref(), all[0].parent.as_deref()), (Some("general-purpose"), Some("Check the parser"), None));
        assert_eq!((all[0].status, all[0].model.as_deref(), all[0].tokens), (Some(Status::Failed), Some("claude-sonnet-5-5"), Some(1032)));
        assert_eq!((all[1].status, all[1].answer.as_deref()), (Some(Status::Failed), Some("Agent type 'nope' not found.")));
        assert_eq!((all[2].parent.as_deref(), all[2].status, all[2].answer.as_deref()), (Some("call-1"), Some(Status::Done), Some("Clean.")));
        assert_eq!((all[2].step.as_deref(), all[2].tokens), (Some("Running git status"), Some(1100)));
        assert!(all.iter().all(|helper| helper.started_at.is_some() && helper.ended_at.is_some()));
    }

    #[test]
    fn a_helper_in_the_background_ends_with_its_task_and_commands_are_not_helpers() {
        let mut stream = vec![
            call("call-1", "Explore", "Read the docs", None),
            json!({ "type": "system", "subtype": "task_started", "task_id": "t1", "tool_use_id": "call-1", "subagent_type": "Explore", "is_backgrounded": true, "task_type": "local_agent" }),
            json!({ "type": "user", "parent_tool_use_id": null, "message": { "content": [{ "type": "tool_result", "tool_use_id": "call-1", "content": [{ "type": "text", "text": "Async agent launched successfully." }] }] } }),
            json!({ "type": "system", "subtype": "task_started", "task_id": "b1", "tool_use_id": "call-9", "description": "npm run dev", "task_type": "local_bash" }),
            json!({ "type": "system", "subtype": "task_notification", "task_id": "b1", "tool_use_id": "call-9", "status": "completed", "summary": "exit 0" }),
        ];
        let all = helpers(&stream);
        assert_eq!((all.len(), all[0].status, &all[0].answer), (1, Some(Status::Running), &None));
        // Written to again after it finished: the same helper, under a new call.
        stream.push(json!({ "type": "system", "subtype": "task_notification", "task_id": "t1", "status": "completed", "summary": "Read." }));
        assert_eq!(helpers(&stream)[0].status, Some(Status::Done));
        stream.push(json!({ "type": "system", "subtype": "task_started", "task_id": "t1", "tool_use_id": "call-7", "subagent_type": "Explore", "task_type": "local_agent" }));
        let all = helpers(&stream);
        assert_eq!((all.len(), all[0].status), (1, Some(Status::Running)));
    }

    /// Claude Code before the task messages: only the call, the helper's steps and the answer.
    #[test]
    fn older_versions_show_helpers_too() {
        let mut start = call("call-1", "general-purpose", "Check the parser", None);
        start["message"]["content"][0]["name"] = json!("Task");
        let step = json!({ "type": "assistant", "parent_tool_use_id": "call-1", "message": { "content": [{ "type": "tool_use", "id": "r1", "name": "Read", "input": { "file_path": "src/parser.cpp" } }] } });
        assert!(is_from_helper(&step) && !is_from_helper(&start));
        let all = helpers(&[start, step, json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "call-1", "content": "It is fine." }] } })]);
        assert_eq!((all[0].step.as_deref(), all[0].status, all[0].answer.as_deref()), (Some("Reading src/parser.cpp"), Some(Status::Done), Some("It is fine.")));
    }

    #[test]
    fn an_update_says_only_what_changed() {
        let update = serde_json::to_value(Update { tokens: Some(5), status: Some(Status::Running), ..Update::of("a") }).unwrap();
        assert_eq!(update, json!({ "id": "a", "tokens": 5, "status": "running" }));
    }
}
