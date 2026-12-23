//! Reviews of pull requests by another agent.
//!
//! The reviewer runs once, read-only, in the author's worktree: it is given what the author was
//! asked and the diff, may read the code around it, and answers with notes for a person: problems
//! (probably wrong), questions (an assumption the user should confirm) and what it checked and
//! found fine, each with its file and line. Claude runs with only Read, Glob and Grep allowed;
//! Codex runs in its read-only sandbox. The review is kept in .agentic_ide/reviews.json with a hash
//! of the diff it saw, so a review of changes that changed since is shown as outdated.

use crate::process::run_checked;
use crate::{agents, chatgpt, codex_agent, git, local_models, opencode_agent, process, secrets};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};

/// A diff larger than this is cut: the reviewer reads the rest of the files itself.
const MAX_DIFF_BYTES: usize = 120_000;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    pub project_root: String,
    /// The pull request: the author agent's tab id.
    pub tab_id: String,
    pub author: String,
    /// What the author was asked.
    pub task: String,
    pub reviewer: String,
    pub provider: String,
    pub model: String,
    /// The reviewer's skills (its own rules for code), added to the instructions.
    #[serde(default)]
    pub instructions: String,
    pub cli_path: Option<String>,
    pub codex_path: Option<String>,
    /// Open-source reviewers: the model server's address (Settings).
    #[serde(default)]
    pub local_server: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: u32,
    /// "problem", "question" or "fine".
    pub kind: String,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub line: Option<u32>,
    pub text: String,
    /// "open", "dismissed" (the user said it is fine), "sent" (to the author), "answered".
    #[serde(default = "open")]
    pub status: String,
    #[serde(default)]
    pub answer: Option<String>,
}

fn open() -> String {
    "open".to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub tab_id: String,
    pub reviewer: String,
    pub model: String,
    /// "problems" or "looksRight".
    pub verdict: String,
    pub summary: String,
    pub notes: Vec<Note>,
    pub diff_hash: String,
    pub cost_usd: Option<f64>,
    pub at: u64,
    /// Set when the review is read: the changes are no longer the ones reviewed.
    #[serde(default, skip_deserializing)]
    pub outdated: bool,
}

/// Where a review reports: ("activity", text), then ("done", review), ("failed", message) or ("stopped", null).
pub type ReviewEvents = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Default)]
pub struct ReviewManager {
    running: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

fn reviews_file(root: &Path) -> PathBuf {
    git::data_directory(root).join("reviews.json")
}

fn read_all(root: &Path) -> HashMap<String, Review> {
    std::fs::read_to_string(reviews_file(root)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

async fn write_all(root: &Path, reviews: &HashMap<String, Review>) -> Result<(), String> {
    git::ensure_data_directory(root).await?;
    let file = reviews_file(root);
    let temporary = file.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(reviews).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())
}

/// The agent's changes as the reviewer sees them: `git diff` of the tracked files, then every new
/// file in full, with line numbers.
pub async fn diff_text(worktree: &Path) -> Result<String, String> {
    let mut text = run_checked("git", &["diff", "--no-color", "--no-ext-diff", "-U5", "HEAD"], worktree).await?;
    let untracked = run_checked("git", &["ls-files", "--others", "--exclude-standard", "-z"], worktree).await?;
    for path in untracked.split('\0').filter(|path| !path.is_empty()) {
        let content = tokio::fs::read(worktree.join(path)).await.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
        text.push_str(&format!("\nNew file {path}:\n"));
        for (index, line) in content.lines().enumerate() {
            text.push_str(&format!("{:>5} + {line}\n", index + 1));
        }
    }
    Ok(text)
}

fn hash(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

/// The reviews of a project, each marked outdated when its agent's changes are not the ones it saw.
pub async fn load(root: &Path) -> Vec<Review> {
    let mut reviews: Vec<Review> = read_all(root).into_values().collect();
    for review in &mut reviews {
        let worktree = git::worktree_path(root, &review.tab_id);
        let current = diff_text(&worktree).await.map(|text| hash(&text)).unwrap_or_default();
        review.outdated = current != review.diff_hash;
    }
    reviews.sort_by_key(|review| std::cmp::Reverse(review.at));
    reviews
}

/// What the user did with a note: "dismissed", "sent", or "answered" with their answer.
pub async fn update_note(root: &Path, tab_id: &str, note: u32, status: &str, answer: Option<String>) -> Result<(), String> {
    if !["open", "dismissed", "sent", "answered"].contains(&status) {
        return Err(format!("Unknown note status {status}"));
    }
    let mut reviews = read_all(root);
    let review = reviews.get_mut(tab_id).ok_or("This pull request has no review")?;
    let entry = review.notes.iter_mut().find(|candidate| candidate.id == note).ok_or("No such note")?;
    entry.status = status.to_string();
    if answer.is_some() {
        entry.answer = answer;
    }
    write_all(root, &reviews).await
}

/// Forgets a pull request's review (merged, thrown away, or the agent removed).
pub async fn forget(root: &Path, tab_id: &str) -> Result<(), String> {
    let mut reviews = read_all(root);
    if reviews.remove(tab_id).is_some() {
        write_all(root, &reviews).await?;
    }
    Ok(())
}

/// What the reviewer is told. It answers in the task's language, for a person, as JSON.
pub fn instructions(author: &str, skills: &str) -> String {
    let mut text = format!(
        "You review a pull request that another AI agent, {author}, made in this repository. The current folder is {author}'s branch \
with the changes in it. Do not change any file: read the diff below and, where it helps, the code around it.\n\n\
Look for what would make the change wrong: bugs, broken behaviour, cases it misses, what was asked but not done, risks. \
Also say where the change rests on an assumption the user should confirm. Do not comment on style unless it hides a bug.\n\n\
Write for a person, plainly, in the same language as the task: say what happens and why it matters, not jargon. \
Keep each note to a few sentences.\n\n\
Answer with only this JSON, nothing before or after it:\n\
{{\"verdict\": \"problems\" or \"looksRight\", \"summary\": \"one sentence\", \"notes\": [\n\
  {{\"kind\": \"problem\", \"file\": \"path/from/the/root\", \"line\": 12, \"text\": \"...\"}},\n\
  {{\"kind\": \"question\", \"file\": \"...\", \"line\": 30, \"text\": \"... Is that right?\"}},\n\
  {{\"kind\": \"fine\", \"text\": \"what you checked and found right\"}}\n]}}\n\
\"problem\": probably wrong. \"question\": an assumption to confirm, asked as a question. \"fine\": at most three. \
Lines are in the new version of the file. The verdict is \"problems\" when there is at least one problem."
    );
    if !skills.trim().is_empty() {
        text.push_str(&format!("\n\nYour own rules for code, which this change should follow:\n{skills}"));
    }
    text
}

fn prompt(task: &str, diff: &str) -> String {
    let (shown, cut) = if diff.len() > MAX_DIFF_BYTES {
        let mut end = MAX_DIFF_BYTES;
        while !diff.is_char_boundary(end) {
            end -= 1;
        }
        (&diff[..end], true)
    } else {
        (diff, false)
    };
    let mut text = format!("The task the agent was given:\n<task>\n{}\n</task>\n\nThe changes:\n<diff>\n{shown}\n</diff>", task.trim());
    if cut {
        text.push_str("\n\nThe diff was cut here: read the remaining changed files yourself (git diff HEAD shows them).");
    }
    text
}

/// The JSON object in the reviewer's answer (alone, in a code fence, or after some words).
pub fn parse(answer: &str) -> Result<(String, String, Vec<Note>), String> {
    let start = answer.find('{').ok_or("The reviewer did not answer with a review")?;
    let end = answer.rfind('}').ok_or("The reviewer did not answer with a review")?;
    let value: Value = serde_json::from_str(&answer[start..=end]).map_err(|_| "The reviewer's answer was not a review it could be read as".to_string())?;
    let mut notes = Vec::new();
    for (index, note) in value["notes"].as_array().into_iter().flatten().enumerate() {
        let kind = match note["kind"].as_str().unwrap_or("") {
            "problem" | "bug" => "problem",
            "question" | "assumption" => "question",
            _ => "fine",
        };
        let text = note["text"].as_str().unwrap_or("").trim().to_string();
        if text.is_empty() {
            continue;
        }
        let file = note["file"].as_str().map(|file| file.trim_start_matches("./").to_string()).filter(|file| !file.is_empty());
        let line = note["line"].as_u64().map(|line| line as u32).filter(|line| *line > 0);
        notes.push(Note { id: index as u32 + 1, kind: kind.to_string(), file, line, text, status: open(), answer: None });
    }
    let problems = notes.iter().any(|note| note.kind == "problem");
    let verdict = if problems || value["verdict"] == "problems" { "problems" } else { "looksRight" };
    Ok((verdict.to_string(), value["summary"].as_str().unwrap_or("").trim().to_string(), notes))
}

/// "Reading src/book.cpp", from a Claude stream-json assistant message.
pub(crate) fn activity(message: &Value) -> Option<String> {
    let tool = message["message"]["content"].as_array()?.iter().rev().find(|part| part["type"] == "tool_use")?;
    let input = &tool["input"];
    let target = input["file_path"].as_str().or_else(|| input["path"].as_str()).or_else(|| input["pattern"].as_str()).unwrap_or("");
    Some(match tool["name"].as_str().unwrap_or("") {
        "Read" => format!("Reading {target}"),
        "Grep" => format!("Searching for {target}"),
        "Glob" => format!("Looking for {target}"),
        other => other.to_string(),
    })
}

/// Runs Claude read-only and returns its final answer and cost.
async fn run_claude(request: &ReviewRequest, directory: &Path, system: &str, text: &str, stop: oneshot::Receiver<()>, report: &(dyn Fn(String) + Send + Sync)) -> Result<(String, Option<f64>), String> {
    let api_key = secrets::get_api_key(agents::ANTHROPIC_PROVIDER)?.ok_or("Add your Anthropic API key in Settings first")?;
    let cli = agents::resolve_cli(request.cli_path.as_deref())?;
    run_claude_cli(&cli, &api_key, request, directory, system, text, stop, report).await
}

#[allow(clippy::too_many_arguments)]
async fn run_claude_cli(cli: &Path, api_key: &str, request: &ReviewRequest, directory: &Path, system: &str, text: &str, mut stop: oneshot::Receiver<()>, report: &(dyn Fn(String) + Send + Sync)) -> Result<(String, Option<f64>), String> {
    // Through a file, like the prompt through stdin: no quoting trouble with claude.cmd on Windows.
    let instructions_file = git::data_directory(Path::new(&request.project_root)).join("reviews").join(&request.tab_id).join("instructions.md");
    if let Some(folder) = instructions_file.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    std::fs::write(&instructions_file, system).map_err(|error| format!("Cannot write the reviewer's instructions: {error}"))?;
    let mut command = tokio::process::Command::new(cli);
    command
        .current_dir(directory)
        .arg("-p")
        .args(["--model", &request.model])
        .args(["--output-format", "stream-json", "--verbose"])
        .arg("--append-system-prompt-file")
        .arg(&instructions_file)
        .args(["--permission-mode", "default"])
        .arg("--allowedTools")
        .args(["Read", "Glob", "Grep"])
        .arg("--disallowedTools")
        .args(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "WebFetch", "WebSearch"])
        .env("ANTHROPIC_API_KEY", api_key)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    process::own_tree(&mut command);
    let mut child = command.spawn().map_err(|error| format!("Cannot start the reviewer: {error}"))?;
    // Returning before `finished` stops it with everything it started.
    let tree = process::Tree::of(&child);
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(text.as_bytes()).await.map_err(|error| format!("Cannot send the review to the reviewer: {error}"))?;
    }
    let mut lines = BufReader::new(child.stdout.take().ok_or("The reviewer has no output")?).lines();
    let mut answer = None;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                let Ok(Some(line)) = line else { break };
                let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
                match message["type"].as_str() {
                    Some("assistant") => {
                        if let Some(line) = activity(&message) {
                            report(line);
                        }
                    }
                    Some("result") => {
                        if message["is_error"].as_bool().unwrap_or(false) {
                            return Err(format!("The reviewer failed: {}", message["result"].as_str().unwrap_or("no answer")));
                        }
                        answer = Some((message["result"].as_str().unwrap_or("").to_string(), message["total_cost_usd"].as_f64()));
                    }
                    _ => {}
                }
            }
            _ = &mut stop => return Err("stopped".to_string()),
        }
    }
    let _ = child.wait().await;
    tree.finished();
    answer.ok_or_else(|| "The reviewer ended without an answer".to_string())
}

async fn run_codex(request: &ReviewRequest, directory: &Path, system: &str, text: &str, stop: oneshot::Receiver<()>, store: &chatgpt::Store, report: &(dyn Fn(String) + Send + Sync)) -> Result<(String, Option<f64>), String> {
    let provider = if request.provider == local_models::PROVIDER {
        let server = request.local_server.as_deref().filter(|server| !server.trim().is_empty()).ok_or("Set the server for open-source models in Settings first")?;
        codex_agent::Provider::Local { base_url: local_models::server_url(server)? }
    } else {
        codex_agent::Provider::ChatGpt { access_token: chatgpt::access_token(store).await? }
    };
    let cli = codex_agent::resolve_cli(request.codex_path.as_deref())?;
    let job = codex_agent::Run {
        cli,
        provider,
        model: request.model.clone(),
        prompt: text.to_string(),
        directory: directory.to_path_buf(),
        plan_only: true,
        thread_id: None,
        instructions: String::new(),
        override_instructions: Some(system.to_string()),
    };
    let mut answer = None;
    codex_agent::run(job, stop, |event| match event {
        codex_agent::Event::Activity(line) => report(line),
        codex_agent::Event::Result { text, .. } => answer = Some(text),
        codex_agent::Event::Thread(_) | codex_agent::Event::Helper(_) => {}
    })
    .await?;
    // Included in the ChatGPT plan, or free on the user's own model server.
    answer.map(|text| (text, None)).ok_or_else(|| "The reviewer ended without an answer".to_string())
}

/// A reviewer on OpenCode: read-only, with the review's instructions in place of skills.
async fn run_opencode(request: &ReviewRequest, directory: &Path, system: &str, text: &str, stop: oneshot::Receiver<()>, report: &(dyn Fn(String) + Send + Sync)) -> Result<(String, Option<f64>), String> {
    let job = opencode_agent::Run {
        cli: opencode_agent::resolve_cli(None)?,
        model: request.model.clone(),
        prompt: text.to_string(),
        directory: directory.to_path_buf(),
        plan_only: true,
        session_id: None,
        instructions: String::new(),
        override_instructions: Some(system.to_string()),
    };
    let mut answer = None;
    opencode_agent::run(job, stop, |event| match event {
        codex_agent::Event::Activity(line) => report(line),
        codex_agent::Event::Result { success, text, cost_usd, .. } => answer = Some((success, text, cost_usd)),
        codex_agent::Event::Thread(_) | codex_agent::Event::Helper(_) => {}
    })
    .await?;
    match answer {
        Some((true, text, cost)) => Ok((text, Some(cost))),
        Some((false, text, _)) => Err(text),
        None => Err("The reviewer ended without an answer".to_string()),
    }
}

impl ReviewManager {
    /// Starts a review; `events` receives ("activity", text) while it runs, then ("done", review)
    /// or ("failed", message). Returns once the reviewer has started.
    pub async fn start(self: &Arc<Self>, request: ReviewRequest, store: Arc<chatgpt::Store>, events: ReviewEvents) -> Result<(), String> {
        git::validate_tab_id(&request.tab_id)?;
        let root = PathBuf::from(&request.project_root);
        let worktree = git::worktree_path(&root, &request.tab_id);
        if !worktree.exists() {
            return Err("This agent's worktree is gone".to_string());
        }
        git::gather_commits(&root, &request.tab_id).await?;
        let diff = diff_text(&worktree).await?;
        if diff.trim().is_empty() {
            return Err(format!("{} has no changes to review", request.author));
        }
        let (stop_sender, stop_receiver) = oneshot::channel();
        {
            let mut running = self.running.lock().await;
            if running.contains_key(&request.tab_id) {
                return Err("This pull request is being reviewed already".to_string());
            }
            running.insert(request.tab_id.clone(), stop_sender);
        }
        let manager = self.clone();
        tokio::spawn(async move {
            let system = instructions(&request.author, &request.instructions);
            let text = prompt(&request.task, &diff);
            let report_events = events.clone();
            let report = move |line: String| report_events("activity", Value::String(line));
            let answer = if request.provider == opencode_agent::PROVIDER {
                run_opencode(&request, &worktree, &system, &text, stop_receiver, &report).await
            } else if request.provider == chatgpt::PROVIDER || request.provider == local_models::PROVIDER {
                run_codex(&request, &worktree, &system, &text, stop_receiver, &store, &report).await
            } else {
                run_claude(&request, &worktree, &system, &text, stop_receiver, &report).await
            };
            manager.running.lock().await.remove(&request.tab_id);
            let outcome = answer.and_then(|(answer, cost)| parse(&answer).map(|parsed| (parsed, cost)));
            match outcome {
                Ok(((verdict, summary, notes), cost_usd)) => {
                    let review = Review {
                        tab_id: request.tab_id.clone(),
                        reviewer: request.reviewer.clone(),
                        model: request.model.clone(),
                        verdict,
                        summary,
                        notes,
                        diff_hash: hash(&diff),
                        cost_usd,
                        at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0),
                        outdated: false,
                    };
                    let mut reviews = read_all(&root);
                    reviews.insert(request.tab_id.clone(), review.clone());
                    match write_all(&root, &reviews).await {
                        Ok(()) => events("done", serde_json::to_value(&review).unwrap_or(Value::Null)),
                        Err(error) => events("failed", Value::String(error)),
                    }
                }
                Err(error) if error == "stopped" => events("stopped", Value::Null),
                Err(error) => events("failed", Value::String(error)),
            }
        });
        Ok(())
    }

    pub async fn stop(&self, tab_id: &str) -> bool {
        match self.running.lock().await.remove(tab_id) {
            Some(sender) => sender.send(()).is_ok(),
            None => false,
        }
    }

    pub async fn running(&self) -> Vec<String> {
        self.running.lock().await.keys().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn repository(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("agentic_ide_review_{name}_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(root.join("src")).await.unwrap();
        tokio::fs::write(root.join("src/book.cpp"), "int depth()\n{\n    return 0;\n}\n").await.unwrap();
        for args in [vec!["init", "-q"], vec!["-c", "user.name=t", "-c", "user.email=t@e", "add", "."], vec!["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "-m", "initial"]] {
            run_checked("git", &args, &root).await.unwrap();
        }
        root
    }

    #[test]
    fn answers_are_read_from_json_anywhere_in_the_text() {
        let answer = "Here is my review:\n```json\n{\"verdict\": \"looksRight\", \"summary\": \"One bug.\", \"notes\": [\
            {\"kind\": \"problem\", \"file\": \"./src/book.cpp\", \"line\": 7, \"text\": \"Equal prices jump the queue.\"},\
            {\"kind\": \"assumption\", \"file\": \"src/book.hpp\", \"line\": 0, \"text\": \"1024 levels is enough?\"},\
            {\"kind\": \"fine\", \"text\": \"depth() is unchanged.\"}, {\"kind\": \"fine\", \"text\": \"  \"}]}\n```";
        let (verdict, summary, notes) = parse(answer).unwrap();
        assert_eq!(verdict, "problems", "a problem makes the verdict, whatever the reviewer wrote");
        assert_eq!(summary, "One bug.");
        assert_eq!(notes.len(), 3);
        assert_eq!(notes[0], Note { id: 1, kind: "problem".into(), file: Some("src/book.cpp".into()), line: Some(7), text: "Equal prices jump the queue.".into(), status: "open".into(), answer: None });
        assert_eq!(notes[1].kind, "question");
        assert_eq!(notes[1].line, None);
        assert_eq!(notes[2].file, None);
        assert!(parse("I could not review this.").is_err());
    }

    #[test]
    fn the_reviewer_is_told_to_answer_for_a_person_in_json() {
        let text = instructions("Optimizer", "Use -O3.");
        assert!(text.contains("Optimizer") && text.contains("Do not change any file") && text.contains("same language as the task"));
        assert!(text.contains("\"verdict\"") && text.ends_with("Use -O3."));
        let long = "x".repeat(MAX_DIFF_BYTES + 10);
        assert!(prompt("Make it fast", &long).contains("The diff was cut here"));
        assert!(prompt("Make it fast", "small").contains("<task>\nMake it fast\n</task>"));
    }

    #[tokio::test]
    async fn the_diff_has_changes_and_new_files_and_marks_reviews_outdated() {
        let root = repository("diff").await;
        let worktree = git::create_worktree(&root, "optimizer-1").await.unwrap();
        tokio::fs::write(worktree.join("src/book.cpp"), "int depth()\n{\n    return 1;\n}\n").await.unwrap();
        tokio::fs::write(worktree.join("src/level.hpp"), "#pragma once\nstruct Level {};\n").await.unwrap();
        let diff = diff_text(&worktree).await.unwrap();
        assert!(diff.contains("-    return 0;") && diff.contains("+    return 1;"), "{diff}");
        assert!(diff.contains("New file src/level.hpp:\n    1 + #pragma once\n    2 + struct Level {};"), "{diff}");

        let review = Review { tab_id: "optimizer-1".into(), reviewer: "Reviewer".into(), model: "m".into(), verdict: "problems".into(), summary: String::new(), notes: vec![Note { id: 1, kind: "problem".into(), file: None, line: None, text: "x".into(), status: open(), answer: None }], diff_hash: hash(&diff), cost_usd: Some(0.04), at: 1, outdated: false };
        write_all(&root, &HashMap::from([("optimizer-1".to_string(), review)])).await.unwrap();
        assert!(!load(&root).await[0].outdated);
        update_note(&root, "optimizer-1", 1, "answered", Some("Yes".into())).await.unwrap();
        let loaded = load(&root).await;
        assert_eq!(loaded[0].notes[0].status, "answered");
        assert_eq!(loaded[0].notes[0].answer.as_deref(), Some("Yes"));
        // The agent changed its work after the review.
        tokio::fs::write(worktree.join("src/book.cpp"), "int depth()\n{\n    return 2;\n}\n").await.unwrap();
        assert!(load(&root).await[0].outdated);
        forget(&root, "optimizer-1").await.unwrap();
        assert!(load(&root).await.is_empty());
        let _ = git::remove_worktree(&root, "optimizer-1").await;
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    /// The Claude CLI is started read-only, in the author's worktree, with the instructions in a
    /// file and the review through stdin; its stream gives the activity, the answer and the cost.
    #[cfg(unix)]
    #[tokio::test]
    async fn claude_runs_read_only_and_its_answer_is_read() {
        let root = repository("cli").await;
        let worktree = git::create_worktree(&root, "optimizer-3").await.unwrap();
        let script = root.join("fake-claude.sh");
        let record = root.join("arguments.txt");
        let stdin_copy = root.join("stdin.txt");
        let answer = r#"{"type":"result","subtype":"success","is_error":false,"result":"{\"verdict\":\"looksRight\",\"summary\":\"Fine.\",\"notes\":[]}","total_cost_usd":0.012}"#;
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$PWD\" \"$@\" > '{}'\ncat > '{}'\necho '{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{{\"file_path\":\"src/book.cpp\"}}}}]}}}}'\necho '{answer}'\n",
                record.display(),
                stdin_copy.display()
            ),
        )
        .unwrap();
        std::process::Command::new("chmod").arg("+x").arg(&script).status().unwrap();
        let request = ReviewRequest { project_root: root.to_string_lossy().into(), tab_id: "optimizer-3".into(), author: "Optimizer".into(), task: "t".into(), reviewer: "Reviewer".into(), provider: "anthropic".into(), model: "claude-haiku-5-5".into(), instructions: String::new(), cli_path: None, codex_path: None, local_server: None };
        let seen = std::sync::Mutex::new(Vec::new());
        let (_stop, receiver) = oneshot::channel();
        let report = |line: String| seen.lock().unwrap().push(line);
        let (text, cost) = run_claude_cli(&script, "key", &request, &worktree, "SYSTEM TEXT", "THE REVIEW", receiver, &report).await.unwrap();
        assert!(text.contains("looksRight"));
        assert_eq!(cost, Some(0.012));
        assert_eq!(seen.lock().unwrap().as_slice(), ["Reading src/book.cpp".to_string()]);
        let arguments = std::fs::read_to_string(&record).unwrap();
        let lines: Vec<&str> = arguments.lines().collect();
        assert_eq!(std::fs::canonicalize(lines[0]).unwrap(), std::fs::canonicalize(&worktree).unwrap(), "runs in the author's worktree");
        let allowed = lines.iter().position(|line| *line == "--allowedTools").unwrap();
        assert_eq!(&lines[allowed + 1..allowed + 4], ["Read", "Glob", "Grep"]);
        let denied = lines.iter().position(|line| *line == "--disallowedTools").unwrap();
        assert!(lines[denied + 1..].contains(&"Edit") && lines[denied + 1..].contains(&"Write") && lines[denied + 1..].contains(&"Bash"));
        let file = lines[lines.iter().position(|line| *line == "--append-system-prompt-file").unwrap() + 1];
        assert_eq!(std::fs::read_to_string(file).unwrap(), "SYSTEM TEXT");
        assert_eq!(std::fs::read_to_string(&stdin_copy).unwrap(), "THE REVIEW");
        let _ = git::remove_worktree(&root, "optimizer-3").await;
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    /// A real review, when the Claude agent CLI and a key are there (not in CI).
    #[tokio::test]
    #[ignore]
    async fn a_real_review_with_claude() {
        let root = repository("real").await;
        let worktree = git::create_worktree(&root, "optimizer-2").await.unwrap();
        tokio::fs::write(worktree.join("src/book.cpp"), "int depth(int* levels)\n{\n    return levels[10];\n}\n").await.unwrap();
        let manager = Arc::new(ReviewManager::default());
        let (sender, receiver) = std::sync::mpsc::channel();
        let events: ReviewEvents = Arc::new(move |kind, payload| {
            let _ = sender.send((kind.to_string(), payload));
        });
        let request = ReviewRequest { project_root: root.to_string_lossy().into(), tab_id: "optimizer-2".into(), author: "Optimizer".into(), task: "Return the depth".into(), reviewer: "Reviewer".into(), provider: "anthropic".into(), model: "claude-haiku-5-5".into(), instructions: String::new(), cli_path: None, codex_path: None, local_server: None };
        manager.start(request, Arc::new(chatgpt::Store::new(&std::env::temp_dir())), events).await.unwrap();
        let (kind, payload) = loop {
            let (kind, payload) = receiver.recv_timeout(std::time::Duration::from_secs(300)).unwrap();
            if kind != "activity" {
                break (kind, payload);
            }
        };
        assert_eq!(kind, "done", "{payload}");
        let _ = tokio::fs::remove_dir_all(root).await;
    }
}
