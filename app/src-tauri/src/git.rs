//! Every agent tab works in its own git worktree, so agents never edit the same files
//! and the user's working tree stays untouched until they accept a result.

use crate::process::{run, run_checked};
use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_DIFF_FILE_BYTES: u64 = 1 << 20;

pub fn data_directory(root: &Path) -> PathBuf {
    root.join(".agentic_ide")
}

pub fn worktree_path(root: &Path, tab_id: &str) -> PathBuf {
    data_directory(root).join("worktrees").join(tab_id)
}

pub(crate) fn branch_name(tab_id: &str) -> String {
    format!("agentic/{tab_id}")
}

pub fn validate_tab_id(tab_id: &str) -> Result<(), String> {
    let valid = !tab_id.is_empty()
        && tab_id.len() <= 64
        && tab_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_');
    if valid {
        Ok(())
    } else {
        Err(format!("Invalid tab id: {tab_id}"))
    }
}

/// Keeps local data out of git, except the project config, which the team can share.
/// Git still reads an ignored .gitignore, so the file stays out of `git status`.
const DATA_GITIGNORE: &str = "*\n!/config.json\n";

/// .agentic_ide holds local data (worktrees, run history, build folders): keep it out of git.
/// The ignore file from older versions ignored everything, config.json included; it is updated.
pub async fn ensure_data_directory(root: &Path) -> Result<(), String> {
    let directory = data_directory(root);
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|error| error.to_string())?;
    let ignore_file = directory.join(".gitignore");
    let current = tokio::fs::read_to_string(&ignore_file).await.ok();
    let outdated = current.as_deref().is_none_or(|text| text.trim() == "*");
    if outdated {
        tokio::fs::write(&ignore_file, DATA_GITIGNORE)
            .await
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The branch the project is on, for the title bar. A detached HEAD gives its short hash; a folder
/// that is not a git repository (or a missing git) gives None.
pub async fn current_branch(root: &Path) -> Option<String> {
    let output = run("git", &["rev-parse", "--abbrev-ref", "HEAD"], root).await.ok()?;
    if !output.success {
        return None;
    }
    let branch = output.stdout.trim();
    if branch != "HEAD" {
        return (!branch.is_empty()).then(|| branch.to_string());
    }
    let hash = run("git", &["rev-parse", "--short", "HEAD"], root).await.ok()?;
    hash.success.then(|| hash.stdout.trim().to_string()).filter(|text| !text.is_empty())
}

pub async fn create_worktree(root: &Path, tab_id: &str) -> Result<PathBuf, String> {
    validate_tab_id(tab_id)?;
    ensure_data_directory(root).await?;
    run_checked("git", &["rev-parse", "--verify", "HEAD"], root)
        .await
        .map_err(|_| "The project needs a git repository with at least one commit".to_string())?;

    let path = worktree_path(root, tab_id);
    if path.exists() {
        return Ok(path);
    }
    let path_text = path.to_string_lossy().into_owned();
    run_checked(
        "git",
        &["worktree", "add", "-b", &branch_name(tab_id), &path_text, "HEAD"],
        root,
    )
    .await?;
    Ok(path)
}

/// A detached worktree at HEAD, used as the benchmark baseline.
pub async fn baseline_worktree(root: &Path) -> Result<PathBuf, String> {
    ensure_data_directory(root).await?;
    let path = worktree_path(root, "_baseline");
    let path_text = path.to_string_lossy().into_owned();
    if path.exists() {
        let head = run_checked("git", &["rev-parse", "HEAD"], root).await?;
        run_checked("git", &["checkout", "--detach", head.trim()], &path).await?;
    } else {
        run_checked("git", &["worktree", "add", "--detach", &path_text, "HEAD"], root).await?;
    }
    Ok(path)
}

pub async fn remove_worktree(root: &Path, tab_id: &str) -> Result<(), String> {
    validate_tab_id(tab_id)?;
    let path_text = worktree_path(root, tab_id).to_string_lossy().into_owned();
    run_checked("git", &["worktree", "remove", "--force", &path_text], root).await?;
    // The branch only exists for edit runs; a missing branch is fine.
    let _ = run("git", &["branch", "-D", &branch_name(tab_id)], root).await;
    Ok(())
}

#[derive(Serialize, Clone)]
pub struct ChangedFile {
    pub path: String,
    pub status: String, // added | modified | deleted
    pub original: String,
    pub modified: String,
    pub too_large: bool,
}

async fn read_text(path: &Path) -> (String, bool) {
    match tokio::fs::metadata(path).await {
        Ok(metadata) if metadata.len() > MAX_DIFF_FILE_BYTES => (String::new(), true),
        Ok(_) => (
            tokio::fs::read(path)
                .await
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default(),
            false,
        ),
        Err(_) => (String::new(), false),
    }
}

/// Files changed in a worktree relative to HEAD, with both versions for the diff view.
pub async fn changed_files(worktree: &Path) -> Result<Vec<ChangedFile>, String> {
    let status = run_checked(
        "git",
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        worktree,
    )
    .await?;

    let mut files = Vec::new();
    let mut entries = status.split('\0').filter(|entry| entry.len() > 3);
    while let Some(entry) = entries.next() {
        let code = &entry[..2];
        let path = entry[3..].to_string();
        if code.starts_with('R') || code.starts_with('C') {
            entries.next(); // the old path of a rename or copy
        }

        let status = if code == "??" || code.contains('A') {
            "added"
        } else if code.contains('D') {
            "deleted"
        } else {
            "modified"
        };

        let original = if status == "added" {
            String::new()
        } else {
            run("git", &["show", &format!("HEAD:{path}")], worktree)
                .await
                .map(|output| output.stdout)
                .unwrap_or_default()
        };
        let (modified, too_large) = if status == "deleted" {
            (String::new(), false)
        } else {
            read_text(&worktree.join(&path)).await
        };

        files.push(ChangedFile {
            path,
            status: status.to_string(),
            original,
            modified,
            too_large,
        });
    }
    Ok(files)
}

#[derive(Serialize)]
pub struct ApplyResult {
    pub applied: Vec<String>,
    pub conflicts: Vec<String>,
}

/// Copies an agent's changes into the user's working tree. A file the user changed
/// since HEAD is a conflict and is left alone unless force is set.
pub async fn apply_to_root(root: &Path, worktree: &Path, force: bool) -> Result<ApplyResult, String> {
    let files = changed_files(worktree).await?;
    let mut result = ApplyResult {
        applied: Vec::new(),
        conflicts: Vec::new(),
    };

    for file in files {
        let target = root.join(&file.path);
        let target_exists = target.exists();
        let conflict = if file.status == "added" {
            target_exists
        } else {
            let (current, _) = read_text(&target).await;
            !target_exists || current != file.original
        };
        if conflict && !force {
            result.conflicts.push(file.path);
            continue;
        }

        if file.status == "deleted" {
            let _ = tokio::fs::remove_file(&target).await;
        } else {
            if let Some(parent) = target.parent() {
                tokio::fs::create_dir_all(parent)
                    .await
                    .map_err(|error| error.to_string())?;
            }
            tokio::fs::copy(worktree.join(&file.path), &target)
                .await
                .map_err(|error| format!("Cannot copy {}: {error}", file.path))?;
        }
        result.applied.push(file.path);
    }
    Ok(result)
}

const COMMITTER: [&str; 4] = ["-c", "user.name=Agentic IDE", "-c", "user.email=agentic-ide@localhost"];

/// Accepted changes become the agent's new starting point: they are committed on its branch, so
/// its next diff shows only what it changes after this.
pub async fn commit_worktree(worktree: &Path) -> Result<(), String> {
    run_checked("git", &["add", "-A"], worktree).await?;
    if run_checked("git", &["status", "--porcelain"], worktree).await?.trim().is_empty() {
        return Ok(());
    }
    let mut args: Vec<&str> = COMMITTER.to_vec();
    args.extend(["commit", "-q", "--no-verify", "-m", "Changes accepted in Agentic IDE"]);
    run_checked("git", &args, worktree).await.map(|_| ())
}

/// Throws away what an agent changed since its last accepted state.
pub async fn reset_worktree(worktree: &Path) -> Result<(), String> {
    run_checked("git", &["reset", "-q", "--hard", "HEAD"], worktree).await?;
    run_checked("git", &["clean", "-q", "-f", "-d"], worktree).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::run_checked;

    async fn temporary_repository(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("agentic_ide_git_{name}_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(root.join("src")).await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "int main()\n{\n    return 0;\n}\n").await.unwrap();
        tokio::fs::write(root.join("README.md"), "demo\n").await.unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["-c", "user.name=test", "-c", "user.email=test@example.com", "add", "."],
            vec!["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "initial"],
        ] {
            run_checked("git", &args, &root).await.unwrap();
        }
        root
    }

    #[tokio::test]
    async fn current_branch_is_read_and_absent_outside_git() {
        let root = temporary_repository("branch").await;
        run_checked("git", &["checkout", "-q", "-b", "feature/stats"], &root).await.unwrap();
        assert_eq!(current_branch(&root).await.as_deref(), Some("feature/stats"));

        let outside = std::env::temp_dir().join(format!("agentic_ide_not_git_{}", std::process::id()));
        tokio::fs::create_dir_all(&outside).await.unwrap();
        assert_eq!(current_branch(&outside).await, None);
        let _ = tokio::fs::remove_dir_all(&outside).await;
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn worktree_changes_are_listed_and_applied() {
        let root = temporary_repository("apply").await;
        let worktree = create_worktree(&root, "opus-1").await.unwrap();

        tokio::fs::write(worktree.join("src/main.cpp"), "int main()\n{\n    return 1;\n}\n").await.unwrap();
        tokio::fs::write(worktree.join("src/new_file.hpp"), "#pragma once\n").await.unwrap();
        tokio::fs::remove_file(worktree.join("README.md")).await.unwrap();

        let mut files = changed_files(&worktree).await.unwrap();
        files.sort_by(|left, right| left.path.cmp(&right.path));
        let summary: Vec<(&str, &str)> = files.iter().map(|file| (file.path.as_str(), file.status.as_str())).collect();
        assert_eq!(summary, vec![("README.md", "deleted"), ("src/main.cpp", "modified"), ("src/new_file.hpp", "added")]);
        assert!(files[1].original.contains("return 0"));
        assert!(files[1].modified.contains("return 1"));

        let result = apply_to_root(&root, &worktree, false).await.unwrap();
        assert!(result.conflicts.is_empty());
        assert_eq!(result.applied.len(), 3);
        assert!(tokio::fs::read_to_string(root.join("src/main.cpp")).await.unwrap().contains("return 1"));
        assert!(root.join("src/new_file.hpp").exists());
        assert!(!root.join("README.md").exists());

        remove_worktree(&root, "opus-1").await.unwrap();
        assert!(!worktree.exists());
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn user_edits_are_never_overwritten_without_force() {
        let root = temporary_repository("conflict").await;
        let worktree = create_worktree(&root, "sonnet-1").await.unwrap();
        tokio::fs::write(worktree.join("src/main.cpp"), "agent version\n").await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "user version\n").await.unwrap();

        let result = apply_to_root(&root, &worktree, false).await.unwrap();
        assert_eq!(result.conflicts, vec!["src/main.cpp".to_string()]);
        assert_eq!(tokio::fs::read_to_string(root.join("src/main.cpp")).await.unwrap(), "user version\n");

        let forced = apply_to_root(&root, &worktree, true).await.unwrap();
        assert!(forced.conflicts.is_empty());
        assert_eq!(tokio::fs::read_to_string(root.join("src/main.cpp")).await.unwrap(), "agent version\n");
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn only_the_project_config_is_visible_to_git() {
        let root = temporary_repository("ignore").await;
        let data = data_directory(&root);
        tokio::fs::create_dir_all(data.join("builds/tab")).await.unwrap();
        tokio::fs::write(data.join(".gitignore"), "*\n").await.unwrap(); // written by older versions
        ensure_data_directory(&root).await.unwrap();
        tokio::fs::write(data.join("config.json"), "{}").await.unwrap();
        tokio::fs::write(data.join("runs.jsonl"), "").await.unwrap();
        tokio::fs::write(data.join("builds/tab/config.json"), "{}").await.unwrap();

        let status = run_checked("git", &["status", "--porcelain", "--untracked-files=all"], &root).await.unwrap();
        assert_eq!(status.trim(), "?? .agentic_ide/config.json");
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[test]
    fn tab_ids_cannot_escape_the_worktree_folder() {
        assert!(validate_tab_id("opus-l9x2").is_ok());
        assert!(validate_tab_id("../../etc").is_err());
        assert!(validate_tab_id("").is_err());
    }

    #[tokio::test]
    async fn accepted_changes_become_the_agents_starting_point() {
        let root = temporary_repository("commit").await;
        let worktree = create_worktree(&root, "keeper-1").await.unwrap();
        tokio::fs::write(worktree.join("src/main.cpp"), "int main()\n{\n    return 1;\n}\n").await.unwrap();
        assert_eq!(changed_files(&worktree).await.unwrap().len(), 1);
        commit_worktree(&worktree).await.unwrap();
        assert!(changed_files(&worktree).await.unwrap().is_empty());
        commit_worktree(&worktree).await.unwrap(); // nothing to commit is fine

        tokio::fs::write(worktree.join("README.md"), "changed\n").await.unwrap();
        tokio::fs::write(worktree.join("notes.txt"), "new\n").await.unwrap();
        assert_eq!(changed_files(&worktree).await.unwrap().len(), 2);
        reset_worktree(&worktree).await.unwrap();
        assert!(changed_files(&worktree).await.unwrap().is_empty());
        assert_eq!(tokio::fs::read_to_string(worktree.join("src/main.cpp")).await.unwrap(), "int main()\n{\n    return 1;\n}\n");
        remove_worktree(&root, "keeper-1").await.unwrap();
        let _ = tokio::fs::remove_dir_all(root).await;
    }
}
