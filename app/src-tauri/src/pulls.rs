//! Pull requests: what an agent changed in its worktree, taken into the project with git.
//!
//! An agent's pull request is its branch (agentic/<tab id>) with the changes it made since its
//! last accepted state. Merging commits those changes on the agent's branch, then merges the branch
//! into the branch the project is on (`git merge --no-ff`), and can push that branch. A pull request
//! can also go to GitHub instead: the agent's branch is pushed and `gh pr create` opens it.
//! Nothing here runs without the user pressing the button and confirming the commands it shows.
//!
//! What was merged (or sent to GitHub) is kept in .agentic_ide/pulls.json, for the Merged column.

use crate::git;
use crate::process::{run, run_checked};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// What a merge or push would do, for the confirmation: the branch it goes into, the remote,
/// and whether GitHub's command line (gh) is there to open a pull request.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// The branch the project is on; None when HEAD is detached (nothing to merge into).
    pub target: Option<String>,
    pub branch: String,
    /// origin's URL, when the project has one.
    pub remote: Option<String>,
    pub github_cli: bool,
    /// The user's git name and email, which the commits carry; None when git has none.
    pub identity: Option<String>,
}

/// A pull request that left the list: merged into the project, or opened on GitHub.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub tab_id: String,
    pub agent: String,
    pub title: String,
    pub branch: String,
    pub target: String,
    /// "merged" or "github".
    pub outcome: String,
    /// The merge commit (merged) or the agent's commit (github), short.
    pub commit: String,
    pub pushed: bool,
    /// The pull request on GitHub, or GitHub's page to open one.
    #[serde(default)]
    pub url: Option<String>,
    pub files: Vec<String>,
    /// Milliseconds since 1970.
    pub at: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Merged {
    pub record: Record,
    /// The merge happened; the push did not (no remote, rejected, no access): git's reason.
    pub push_error: Option<String>,
}

fn records_file(root: &Path) -> PathBuf {
    git::data_directory(root).join("pulls.json")
}

pub fn history(root: &Path) -> Vec<Record> {
    std::fs::read_to_string(records_file(root)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

async fn remember(root: &Path, record: &Record) -> Result<(), String> {
    git::ensure_data_directory(root).await?;
    let mut records = history(root);
    records.insert(0, record.clone());
    records.truncate(500);
    let file = records_file(root);
    let temporary = file.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&records).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0)
}

async fn git_value(root: &Path, args: &[&str]) -> Option<String> {
    let output = run("git", args, root).await.ok()?;
    let value = output.stdout.trim().to_string();
    (output.success && !value.is_empty()).then_some(value)
}

/// The branch HEAD is on, without the short hash `git::current_branch` gives a detached HEAD.
async fn branch_of(root: &Path) -> Option<String> {
    git_value(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).await
}

pub async fn plan(root: &Path, tab_id: &str) -> Result<Plan, String> {
    git::validate_tab_id(tab_id)?;
    let name = git_value(root, &["config", "user.name"]).await;
    let email = git_value(root, &["config", "user.email"]).await;
    Ok(Plan {
        target: branch_of(root).await,
        branch: git::branch_name(tab_id),
        remote: git_value(root, &["remote", "get-url", "origin"]).await,
        github_cli: crate::toolchain::find_tool("gh").is_some(),
        identity: name.zip(email).map(|(name, email)| format!("{name} <{email}>")),
    })
}

/// The commits carry the user's own git name and email, as if they had committed by hand.
async fn require_identity(root: &Path) -> Result<(), String> {
    let name = git_value(root, &["config", "user.name"]).await;
    let email = git_value(root, &["config", "user.email"]).await;
    if name.is_none() || email.is_none() {
        return Err("git does not know your name and email yet, which every commit carries. Set them once in a terminal:\ngit config --global user.name \"Your Name\"\ngit config --global user.email you@example.com".to_string());
    }
    Ok(())
}

/// Commits the agent's changes on its branch; true when there was something to commit.
async fn commit_agent_changes(root: &Path, tab_id: &str, title: &str, agent: &str) -> Result<(bool, Vec<String>), String> {
    let worktree = &git::worktree_path(root, tab_id);
    if !worktree.exists() {
        return Err("This agent's worktree is gone".to_string());
    }
    git::gather_commits(root, tab_id).await?;
    let files: Vec<String> = git::changed_files(worktree).await?.into_iter().map(|file| file.path).collect();
    run_checked("git", &["add", "-A"], worktree).await?;
    if run_checked("git", &["status", "--porcelain"], worktree).await?.trim().is_empty() {
        return Ok((false, files));
    }
    let body = format!("Made by the agent {agent} in AGENTCode.");
    run_checked("git", &["commit", "-q", "--no-verify", "-m", title, "-m", &body], worktree).await?;
    Ok((true, files))
}

/// Puts the agent's changes back as they were (uncommitted) after a merge or push that failed.
async fn undo_commit(worktree: &Path, committed: bool) {
    if committed {
        let _ = run("git", &["reset", "-q", "--soft", "HEAD~1"], worktree).await;
        let _ = run("git", &["reset", "-q"], worktree).await;
    }
}

fn short_title(title: &str) -> String {
    let line = title.lines().next().unwrap_or("").trim();
    let line = if line.is_empty() { "Changes made by an agent" } else { line };
    line.chars().take(120).collect()
}

/// Merges an agent's pull request into the branch the project is on, then pushes that branch
/// when asked. A merge that cannot happen changes nothing: the agent's changes stay as they were.
pub async fn merge(root: &Path, tab_id: &str, agent: &str, title: &str, push: bool) -> Result<Merged, String> {
    git::validate_tab_id(tab_id)?;
    let target = branch_of(root).await.ok_or("The project is not on a branch (detached HEAD): check out the branch to merge into first")?;
    // The `merge --abort` below is for the merge started here. With one of the user's own still
    // open, it would throw away the conflicts they already resolved.
    if git_value(root, &["rev-parse", "--quiet", "--verify", "MERGE_HEAD"]).await.is_some() {
        return Err(format!("You have a merge into {target} that is not finished. Commit it, or cancel it with git merge --abort, then merge again. Nothing was changed."));
    }
    require_identity(root).await?;
    let title = short_title(title);
    let branch = git::branch_name(tab_id);
    let worktree = git::worktree_path(root, tab_id);
    let (committed, files) = commit_agent_changes(root, tab_id, &title, agent).await?;

    let ahead = git_value(root, &["rev-list", "--count", &format!("{target}..{branch}")]).await.unwrap_or_default();
    if ahead == "0" || ahead.is_empty() {
        undo_commit(&worktree, committed).await;
        return Err(format!("{branch} has nothing that {target} does not already have"));
    }

    let message = format!("Merge {title} ({branch})");
    let merged = run("git", &["merge", "--no-ff", "--no-edit", "-m", &message, &branch], root).await?;
    if !merged.success {
        let conflicts = git_value(root, &["diff", "--name-only", "--diff-filter=U"]).await;
        let _ = run("git", &["merge", "--abort"], root).await;
        undo_commit(&worktree, committed).await;
        let text = format!("{}\n{}", merged.stdout, merged.stderr);
        let error = if let Some(conflicts) = conflicts {
            let files: Vec<&str> = conflicts.lines().collect();
            format!("The merge was stopped: these files were also changed on {target} and git cannot combine them: {}. Nothing was changed.", files.join(", "))
        } else {
            let files = git::files_in_the_way(&text);
            if files.is_empty() {
                format!("git could not merge, nothing was changed: {}", merged.stderr.trim())
            } else {
                format!("You have changes of your own to {} that are not committed, and the merge would overwrite them. Commit or stash them, then merge again. Nothing was changed.", files.join(", "))
            }
        };
        return Err(error);
    }
    let commit = git_value(root, &["rev-parse", "--short", "HEAD"]).await.unwrap_or_default();
    let _ = git::remember_starting_point(root, tab_id).await; // The merge is done whatever happens here.

    let mut push_error = None;
    let mut pushed = false;
    if push {
        if git_value(root, &["remote", "get-url", "origin"]).await.is_none() {
            push_error = Some("This project has no remote named origin to push to".to_string());
        } else {
            let output = run("git", &["push", "origin", &target], root).await?;
            if output.success {
                pushed = true;
            } else {
                push_error = Some(output.stderr.trim().to_string());
            }
        }
    }
    let record = Record { tab_id: tab_id.to_string(), agent: agent.to_string(), title, branch, target, outcome: "merged".to_string(), commit, pushed, url: None, files, at: now_ms() };
    remember(root, &record).await?;
    Ok(Merged { record, push_error })
}

/// GitHub's page for opening a pull request, from origin's URL (https or ssh form).
fn compare_url(remote: &str, target: &str, branch: &str) -> Option<String> {
    let path = remote
        .strip_prefix("git@github.com:")
        .or_else(|| remote.strip_prefix("ssh://git@github.com/"))
        .or_else(|| remote.strip_prefix("https://github.com/"))
        .or_else(|| remote.strip_prefix("http://github.com/"))?;
    let path = path.trim_end_matches('/').trim_end_matches(".git");
    (path.split('/').count() == 2).then(|| format!("https://github.com/{path}/compare/{target}...{branch}?expand=1"))
}

/// Pushes the agent's branch and opens a pull request on GitHub into the branch the project is on.
/// Without gh, the branch is pushed and the returned URL is GitHub's page to open it.
pub async fn open_on_github(root: &Path, tab_id: &str, agent: &str, title: &str, body: &str) -> Result<Record, String> {
    git::validate_tab_id(tab_id)?;
    let target = branch_of(root).await.ok_or("The project is not on a branch (detached HEAD)")?;
    let remote = git_value(root, &["remote", "get-url", "origin"]).await.ok_or("This project has no remote named origin")?;
    require_identity(root).await?;
    let title = short_title(title);
    let branch = git::branch_name(tab_id);
    let worktree = git::worktree_path(root, tab_id);
    let (committed, files) = commit_agent_changes(root, tab_id, &title, agent).await?;

    let pushed = run("git", &["push", "-u", "origin", &branch], root).await?;
    if !pushed.success {
        undo_commit(&worktree, committed).await;
        return Err(format!("git could not push {branch}: {}", pushed.stderr.trim()));
    }
    git::remember_starting_point(root, tab_id).await?;
    let url = match crate::toolchain::find_tool("gh") {
        Some(gh) => {
            let body = if body.trim().is_empty() { format!("Made by the agent {agent} in AGENTCode.") } else { body.to_string() };
            let gh = gh.to_string_lossy().into_owned();
            let created = run(&gh, &["pr", "create", "--base", &target, "--head", &branch, "--title", &title, "--body", &body], root).await?;
            if !created.success {
                return Err(format!("{branch} was pushed, but gh could not open the pull request: {}", created.stderr.trim()));
            }
            created.stdout.lines().rev().find(|line| line.starts_with("http")).map(str::to_string)
        }
        None => compare_url(&remote, &target, &branch),
    };
    let commit = git_value(&worktree, &["rev-parse", "--short", "HEAD"]).await.unwrap_or_default();
    let record = Record { tab_id: tab_id.to_string(), agent: agent.to_string(), title, branch, target, outcome: "github".to_string(), commit, pushed: true, url, files, at: now_ms() };
    remember(root, &record).await?;
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn repository(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("agentic_ide_pulls_{name}_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(root.join("src")).await.unwrap();
        tokio::fs::write(root.join("src/book.cpp"), "int depth()\n{\n    return 0;\n}\n").await.unwrap();
        tokio::fs::write(root.join("README.md"), "book\n").await.unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.name", "Arthur"],
            vec!["config", "user.email", "arthur@example.com"],
            vec!["add", "."],
            vec!["commit", "-q", "-m", "initial"],
        ] {
            run_checked("git", &args, &root).await.unwrap();
        }
        root
    }

    async fn agent_edits(root: &Path, tab_id: &str) -> PathBuf {
        let worktree = git::create_worktree(root, tab_id).await.unwrap();
        tokio::fs::write(worktree.join("src/book.cpp"), "int depth()\n{\n    return 1;\n}\n").await.unwrap();
        tokio::fs::write(worktree.join("src/level.hpp"), "#pragma once\n").await.unwrap();
        worktree
    }

    #[tokio::test]
    async fn the_plan_names_the_branch_remote_and_identity() {
        let root = repository("plan").await;
        let plan = plan(&root, "optimizer-1").await.unwrap();
        assert_eq!(plan.target.as_deref(), Some("main"));
        assert_eq!(plan.branch, "agentic/optimizer-1");
        assert_eq!(plan.remote, None);
        assert_eq!(plan.identity.as_deref(), Some("Arthur <arthur@example.com>"));
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn merging_brings_the_changes_into_the_branch_and_remembers_it() {
        let root = repository("merge").await;
        let worktree = agent_edits(&root, "optimizer-1").await;
        let merged = merge(&root, "optimizer-1", "Optimizer", "Return the depth\n\nlonger text", false).await.unwrap();
        assert!(merged.push_error.is_none());
        assert_eq!(merged.record.title, "Return the depth");
        assert_eq!(merged.record.target, "main");
        assert_eq!(merged.record.files, vec!["src/book.cpp".to_string(), "src/level.hpp".to_string()]);
        // The project has the agent's files, committed, through a merge commit by the user.
        assert!(tokio::fs::read_to_string(root.join("src/book.cpp")).await.unwrap().contains("return 1;"));
        assert!(root.join("src/level.hpp").is_file());
        assert!(run_checked("git", &["status", "--porcelain"], &root).await.unwrap().trim().is_empty());
        let log = run_checked("git", &["log", "--format=%an|%s|%P", "-2"], &root).await.unwrap();
        let first = log.lines().next().unwrap();
        assert!(first.starts_with("Arthur|Merge Return the depth (agentic/optimizer-1)|"), "{log}");
        assert_eq!(first.split('|').nth(2).unwrap().split(' ').count(), 2, "a merge commit has two parents");
        let agent_commit = run_checked("git", &["log", "--format=%an|%s|%b", "-1", "agentic/optimizer-1"], &root).await.unwrap();
        assert!(agent_commit.starts_with("Arthur|Return the depth|Made by the agent Optimizer"), "{agent_commit}");
        // The agent goes on from its merged state: nothing left to merge.
        assert!(git::changed_files(&worktree).await.unwrap().is_empty());
        assert_eq!(history(&root).len(), 1);
        assert!(merge(&root, "optimizer-1", "Optimizer", "Again", false).await.unwrap_err().contains("nothing"));
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    /// Only what the user saw is merged: an agent's own commits are part of its pull request, and
    /// what was undone in them (outside its files) does not come back through the branch.
    #[tokio::test]
    async fn commits_made_by_the_agent_do_not_bypass_the_pull_request() {
        let root = repository("own_commits").await;
        let worktree = agent_edits(&root, "committer-1").await;
        tokio::fs::write(worktree.join("README.md"), "not asked for\n").await.unwrap();
        run_checked("git", &["add", "-A"], &worktree).await.unwrap();
        run_checked("git", &["commit", "-q", "-m", "the agent's own commit"], &worktree).await.unwrap();

        git::gather_commits(&root, "committer-1").await.unwrap();
        assert_eq!(git::undo_outside_scope(&worktree, &["src".to_string()]).await.unwrap(), vec!["README.md".to_string()]);
        // It commits once more before the user merges.
        run_checked("git", &["commit", "-q", "-am", "another one"], &worktree).await.unwrap();

        let merged = merge(&root, "committer-1", "Committer", "Return the depth", false).await.unwrap();
        let mut files = merged.record.files.clone();
        files.sort();
        assert_eq!(files, vec!["src/book.cpp".to_string(), "src/level.hpp".to_string()]);
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "book\n");
        let log = run_checked("git", &["log", "--topo-order", "--format=%s"], &root).await.unwrap();
        assert_eq!(log.lines().collect::<Vec<_>>(), vec!["Merge Return the depth (agentic/committer-1)", "Return the depth", "initial"]);
        git::gather_commits(&root, "committer-1").await.unwrap();
        assert!(git::changed_files(&worktree).await.unwrap().is_empty(), "merged work is not offered again");
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn a_conflict_changes_nothing() {
        let root = repository("conflict").await;
        let worktree = agent_edits(&root, "latency-1").await;
        // Meanwhile the user changed the same line on main.
        tokio::fs::write(root.join("src/book.cpp"), "int depth()\n{\n    return 2;\n}\n").await.unwrap();
        run_checked("git", &["commit", "-q", "-am", "mine"], &root).await.unwrap();
        let head = run_checked("git", &["rev-parse", "HEAD"], &root).await.unwrap();

        let error = merge(&root, "latency-1", "Latency", "Faster depth", false).await.unwrap_err();
        assert!(error.contains("src/book.cpp") && error.contains("Nothing was changed"), "{error}");
        assert_eq!(run_checked("git", &["rev-parse", "HEAD"], &root).await.unwrap(), head);
        assert!(run_checked("git", &["status", "--porcelain"], &root).await.unwrap().trim().is_empty());
        // The agent's changes are still there to look at, uncommitted.
        let mut changed: Vec<String> = git::changed_files(&worktree).await.unwrap().into_iter().map(|file| file.path).collect();
        changed.sort();
        assert_eq!(changed, vec!["src/book.cpp".to_string(), "src/level.hpp".to_string()]);
        assert!(history(&root).is_empty());
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn uncommitted_changes_of_the_user_are_never_overwritten() {
        let root = repository("dirty").await;
        agent_edits(&root, "sanitizer-1").await;
        tokio::fs::write(root.join("src/book.cpp"), "// my work in progress\n").await.unwrap();
        let error = merge(&root, "sanitizer-1", "Sanitizer", "Check depth", false).await.unwrap_err();
        assert!(error.contains("src/book.cpp") && error.contains("Commit or stash"), "{error}");
        assert_eq!(tokio::fs::read_to_string(root.join("src/book.cpp")).await.unwrap(), "// my work in progress\n");
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn a_merge_the_user_has_not_finished_is_left_alone() {
        let root = repository("unfinished").await;
        let worktree = agent_edits(&root, "latency-2").await;
        // The user merges a branch of their own, gets a conflict and resolves it by hand.
        run_checked("git", &["switch", "-q", "-c", "feature"], &root).await.unwrap();
        tokio::fs::write(root.join("README.md"), "feature\n").await.unwrap();
        run_checked("git", &["commit", "-q", "-am", "feature"], &root).await.unwrap();
        run_checked("git", &["switch", "-q", "main"], &root).await.unwrap();
        tokio::fs::write(root.join("README.md"), "main\n").await.unwrap();
        run_checked("git", &["commit", "-q", "-am", "main"], &root).await.unwrap();
        assert!(!run("git", &["merge", "feature"], &root).await.unwrap().success);
        tokio::fs::write(root.join("README.md"), "resolved by hand\n").await.unwrap();
        run_checked("git", &["add", "README.md"], &root).await.unwrap();

        let error = merge(&root, "latency-2", "Latency", "Faster depth", false).await.unwrap_err();
        assert!(error.contains("not finished") && error.contains("Nothing was changed"), "{error}");
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "resolved by hand\n");
        assert!(root.join(".git/MERGE_HEAD").is_file(), "the user's merge is still open");
        assert_eq!(git::changed_files(&worktree).await.unwrap().len(), 2, "the agent's changes are not committed");

        // Once it is finished, the agent's changes merge as usual.
        run_checked("git", &["commit", "-q", "--no-edit"], &root).await.unwrap();
        merge(&root, "latency-2", "Latency", "Faster depth", false).await.unwrap();
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "resolved by hand\n");
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn merge_and_push_reaches_the_remote() {
        let root = repository("push").await;
        let remote = std::env::temp_dir().join(format!("agentic_ide_pulls_remote_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&remote).await;
        run_checked("git", &["init", "-q", "--bare", &remote.to_string_lossy()], &root).await.unwrap();
        run_checked("git", &["remote", "add", "origin", &remote.to_string_lossy()], &root).await.unwrap();
        run_checked("git", &["push", "-q", "origin", "main"], &root).await.unwrap();
        agent_edits(&root, "optimizer-2").await;

        let merged = merge(&root, "optimizer-2", "Optimizer", "Return the depth", true).await.unwrap();
        assert!(merged.record.pushed, "{:?}", merged.push_error);
        let local = run_checked("git", &["rev-parse", "main"], &root).await.unwrap();
        let pushed = run_checked("git", &["rev-parse", "main"], &remote).await.unwrap();
        assert_eq!(local, pushed);

        // Without a remote the merge still happens, and says why it did not push.
        let alone = repository("no_remote").await;
        agent_edits(&alone, "optimizer-3").await;
        let merged = merge(&alone, "optimizer-3", "Optimizer", "Return the depth", true).await.unwrap();
        assert!(!merged.record.pushed);
        assert!(merged.push_error.unwrap().contains("no remote"));
        let _ = tokio::fs::remove_dir_all(root).await;
        let _ = tokio::fs::remove_dir_all(remote).await;
        let _ = tokio::fs::remove_dir_all(alone).await;
    }

    #[tokio::test]
    async fn without_gh_the_branch_is_pushed_and_github_page_given() {
        if crate::toolchain::find_tool("gh").is_some() {
            return;
        }
        let root = repository("github").await;
        let remote = std::env::temp_dir().join(format!("agentic_ide_pulls_gh_remote_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&remote).await;
        run_checked("git", &["init", "-q", "--bare", &remote.to_string_lossy()], &root).await.unwrap();
        run_checked("git", &["remote", "add", "origin", &remote.to_string_lossy()], &root).await.unwrap();
        agent_edits(&root, "reviewer-1").await;
        let record = open_on_github(&root, "reviewer-1", "Reviewer", "Level header", "").await.unwrap();
        assert_eq!(record.outcome, "github");
        // A local folder as origin is not GitHub: no page to give.
        assert_eq!(record.url, None);
        assert!(run_checked("git", &["rev-parse", "agentic/reviewer-1"], &remote).await.is_ok());
        let _ = tokio::fs::remove_dir_all(root).await;
        let _ = tokio::fs::remove_dir_all(remote).await;
    }

    #[test]
    fn github_pages_come_from_https_and_ssh_remotes() {
        assert_eq!(compare_url("git@github.com:arthur/order-book.git", "main", "agentic/a").as_deref(), Some("https://github.com/arthur/order-book/compare/main...agentic/a?expand=1"));
        assert_eq!(compare_url("https://github.com/arthur/order-book", "dev", "agentic/b").as_deref(), Some("https://github.com/arthur/order-book/compare/dev...agentic/b?expand=1"));
        assert_eq!(compare_url("https://gitlab.com/arthur/order-book.git", "main", "agentic/c"), None);
    }

    #[test]
    fn files_git_would_overwrite_are_read() {
        let stderr = "error: Your local changes to the following files would be overwritten by merge:\n\tsrc/book.cpp\n\tREADME.md\nPlease commit your changes or stash them before you merge.\nAborting\n";
        assert_eq!(git::files_in_the_way(stderr), vec!["src/book.cpp".to_string(), "README.md".to_string()]);
    }
}
