//! Tasks from Backlog.md (github.com/MrLesk/Backlog.md): Markdown files in the project's backlog/
//! folder, read and changed only through Backlog.md's own command, `backlog`, so the files stay in
//! its format and its board and command see the same tasks. The user's `backlog` is used when it is
//! installed; Agentic IDE can install its own copy (managed.rs).

use crate::process::command;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(30);

/// Whether the project's tasks can be shown, for the Tasks and pull requests screen.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The `backlog` command was found.
    pub installed: bool,
    /// The project has a Backlog.md folder.
    pub initialized: bool,
    /// The statuses the project uses, first to last ("To Do", "In Progress", "Done").
    pub statuses: Vec<String>,
}

fn cli() -> Option<PathBuf> {
    crate::toolchain::find_tool("backlog")
}

/// Backlog.md keeps its settings in one of these places.
fn initialized(root: &Path) -> bool {
    ["backlog/config.yml", ".backlog/config.yml", "backlog.config.yml"].iter().any(|path| root.join(path).is_file())
}

/// Runs `backlog` in the project and returns its output; its own error message when it fails.
async fn backlog(root: &Path, arguments: &[&str]) -> Result<String, String> {
    let program = cli().ok_or("Backlog.md is not installed")?;
    let mut process = command(&program.to_string_lossy(), root);
    process.args(arguments).env("BACKLOG_CWD", root).env("NO_COLOR", "1");
    let output = tokio::time::timeout(TIMEOUT, process.output()).await.map_err(|_| "Backlog.md did not answer".to_string())?.map_err(|error| format!("Cannot run Backlog.md: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() {
        Ok(stdout)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let message = if stderr.trim().is_empty() { stdout.trim().to_string() } else { stderr.trim().to_string() };
        Err(format!("Backlog.md: {message}"))
    }
}

pub async fn status(root: &Path) -> Status {
    let installed = cli().is_some();
    let initialized = initialized(root);
    let statuses = if installed && initialized {
        backlog(root, &["config", "get", "statuses"]).await.map(|text| text.trim().split(',').map(|status| status.trim().to_string()).filter(|status| !status.is_empty()).collect()).unwrap_or_default()
    } else {
        Vec::new()
    };
    Status { installed, initialized, statuses }
}

/// Sets Backlog.md up in the project: its backlog/ folder and settings. Nothing is committed and
/// no instructions for agents are written into the project (the IDE gives agents their task).
pub async fn init(root: &Path, name: &str) -> Result<(), String> {
    if initialized(root) {
        return Ok(());
    }
    let name = if name.trim().is_empty() { "project" } else { name.trim() };
    backlog(root, &["init", name, "--defaults", "--integration-mode", "none"]).await.map(|_| ())
}

/// Every task, as `backlog task list --json` gives them (versioned JSON).
pub async fn tasks(root: &Path) -> Result<Value, String> {
    let output = backlog(root, &["task", "list", "--json"]).await?;
    let value: Value = serde_json::from_str(&output).map_err(|_| "Backlog.md's task list could not be read".to_string())?;
    if value["schemaVersion"].as_u64() != Some(1) {
        return Err(format!("This version of Backlog.md answers in a format Agentic IDE does not know (schema {})", value["schemaVersion"]));
    }
    Ok(value["tasks"].clone())
}

/// One task with its description and acceptance criteria.
pub async fn task(root: &Path, id: &str) -> Result<Value, String> {
    valid_id(id)?;
    let output = backlog(root, &["task", "view", id, "--json"]).await?;
    let value: Value = serde_json::from_str(&output).map_err(|_| "Backlog.md's task could not be read".to_string())?;
    Ok(value["task"].clone())
}

fn valid_id(id: &str) -> Result<(), String> {
    let ok = id.len() <= 40 && id.starts_with(|character: char| character.is_ascii_alphanumeric()) && id.chars().all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '.');
    if ok {
        Ok(())
    } else {
        Err(format!("\"{id}\" is not a task id"))
    }
}

/// Text for the command line: one line (Backlog.md's criteria and titles are single-line).
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Creates a task; returns its id.
pub async fn create(root: &Path, title: &str, description: &str, criteria: &[String], priority: Option<&str>) -> Result<String, String> {
    let title = one_line(title);
    if title.is_empty() {
        return Err("A task needs a title".to_string());
    }
    let criteria: Vec<String> = criteria.iter().map(|criterion| one_line(criterion)).filter(|criterion| !criterion.is_empty()).collect();
    let mut arguments: Vec<&str> = vec!["task", "create", &title];
    if !description.trim().is_empty() {
        arguments.extend(["--description", description.trim()]);
    }
    for criterion in &criteria {
        arguments.extend(["--ac", criterion.as_str()]);
    }
    if let Some(priority) = priority.filter(|priority| ["high", "medium", "low"].contains(priority)) {
        arguments.extend(["--priority", priority]);
    }
    let output = backlog(root, &arguments).await?;
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix("Created task ").map(|id| id.trim().to_string()))
        .ok_or_else(|| format!("Backlog.md did not say which task it created: {}", output.trim()))
}

/// Moves a task to `status`; `assignee` replaces who it is given to, `notes` are appended to its
/// implementation notes and `summary` becomes its final summary.
pub async fn update(root: &Path, id: &str, status: &str, assignee: Option<&str>, notes: Option<&str>, summary: Option<&str>) -> Result<(), String> {
    valid_id(id)?;
    let mut arguments: Vec<String> = vec!["task".into(), "edit".into(), id.into(), "--status".into(), status.into()];
    if let Some(assignee) = assignee {
        arguments.extend(["--assignee".into(), format!("@{}", one_line(assignee).replace(' ', "-"))]);
    }
    if let Some(notes) = notes.filter(|notes| !notes.trim().is_empty()) {
        arguments.extend(["--append-notes".into(), notes.trim().to_string()]);
    }
    if let Some(summary) = summary.filter(|summary| !summary.trim().is_empty()) {
        arguments.extend(["--final-summary".into(), summary.trim().to_string()]);
    }
    let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
    backlog(root, &arguments).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn project(name: &str) -> Option<PathBuf> {
        cli()?;
        let root = std::env::temp_dir().join(format!("agentic_backlog_{name}_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(&root).await.unwrap();
        for args in [vec!["init", "-q"], vec!["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "--allow-empty", "-m", "initial"]] {
            crate::process::run_checked("git", &args, &root).await.unwrap();
        }
        Some(root)
    }

    #[test]
    fn task_ids_and_lines_are_checked() {
        assert!(valid_id("TASK-7").is_ok() && valid_id("task-1.2").is_ok());
        assert!(valid_id("--status").is_err() && valid_id("a b").is_err() && valid_id("").is_err());
        assert_eq!(one_line("  Tests\n pass  "), "Tests pass");
    }

    /// With Backlog.md installed (here or by the IDE): set up, create, list, give to an agent, finish.
    #[tokio::test]
    async fn tasks_go_from_to_do_to_done_through_backlog() {
        let Some(root) = project("flow").await else { return };
        let before = status(&root).await;
        assert!(before.installed && !before.initialized);
        init(&root, "ORDER BOOK").await.unwrap();
        let after = status(&root).await;
        assert!(after.initialized);
        assert_eq!(after.statuses, vec!["To Do", "In Progress", "Done"]);
        assert!(!root.join("AGENTS.md").exists() && !root.join("CLAUDE.md").exists(), "no agent instructions written");

        let id = create(&root, "Add stop-loss\norders", "Orders that sell below a price.", &["Tests pass".to_string(), "Insert stays\nO(log n)".to_string(), " ".to_string()], Some("high")).await.unwrap();
        assert_eq!(id, "TASK-1");
        let list = tasks(&root).await.unwrap();
        assert_eq!(list[0]["title"], "Add stop-loss orders");
        assert_eq!(list[0]["status"], "To Do");
        assert_eq!(list[0]["priority"], "high");
        let one = task(&root, &id).await.unwrap();
        assert_eq!(one["description"], "Orders that sell below a price.");
        let criteria: Vec<&str> = one["acceptanceCriteria"].as_array().unwrap().iter().map(|criterion| criterion["text"].as_str().unwrap()).collect();
        assert_eq!(criteria, vec!["Tests pass", "Insert stays O(log n)"]);

        update(&root, &id, "In Progress", Some("Optimizer"), Some("Given to Optimizer in Agentic IDE."), None).await.unwrap();
        let one = task(&root, &id).await.unwrap();
        assert_eq!(one["status"], "In Progress");
        assert_eq!(one["assignees"][0], "@Optimizer");
        update(&root, &id, "Done", None, None, Some("Merged into main (9f3c2aa).")).await.unwrap();
        let one = task(&root, &id).await.unwrap();
        assert_eq!(one["status"], "Done");
        assert!(one["finalSummary"].as_str().unwrap().contains("9f3c2aa"));
        assert!(task(&root, "TASK-99").await.is_err());
        let _ = tokio::fs::remove_dir_all(root).await;
    }
}
