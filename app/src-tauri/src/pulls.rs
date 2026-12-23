//! Pull requests: what an agent changed in its worktree, taken into the project with git.
//!
//! An agent's pull request is its branch (agentic/<tab id>) with the changes it made since its
//! last accepted state. Merging commits those changes on the agent's branch, then merges the branch
//! into the branch the project is on (`git merge --no-ff`), and can push that branch. A pull request
//! can also go to GitHub instead: the agent's branch is pushed and `gh pr create` opens it.
//! Nothing here runs without the user pressing the button and confirming the commands it shows.
//!
//! Accepting is the other way: the changes are copied into the project's files and committed on the
//! agent's branch only. They can still be merged later, which takes the copies' place.
//!
//! What was merged, accepted or sent to GitHub is kept in .agentic_ide/pulls.json, for the Done column.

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

/// A pull request that left the list: merged into the project, accepted into its files, or opened on GitHub.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub tab_id: String,
    pub agent: String,
    pub title: String,
    pub branch: String,
    pub target: String,
    /// "merged", "accepted" or "github".
    pub outcome: String,
    /// The merge commit (merged) or the agent's commit (github), short; empty when accepted.
    pub commit: String,
    pub pushed: bool,
    /// The pull request on GitHub, or GitHub's page to open one.
    #[serde(default)]
    pub url: Option<String>,
    pub files: Vec<String>,
    /// Milliseconds since 1970.
    pub at: u64,
    /// Accepted: some of its files are not committed yet, so it can still be merged. Not kept: read
    /// from git each time.
    #[serde(default)]
    pub uncommitted: bool,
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

/// The history as it stands now: which accepted changes the user has not committed.
pub async fn history_now(root: &Path) -> Vec<Record> {
    let mut records = history(root);
    let mut files: Vec<&str> = records.iter().filter(|record| record.outcome == "accepted").flat_map(|record| record.files.iter().map(String::as_str)).collect();
    files.sort_unstable();
    files.dedup();
    let dirty = if files.is_empty() { Vec::new() } else { uncommitted(root, &files).await };
    for record in &mut records {
        record.uncommitted = record.outcome == "accepted" && record.files.iter().any(|file| dirty.contains(file));
    }
    records
}

/// Those of the files that differ from the project's last commit.
async fn uncommitted(root: &Path, files: &[&str]) -> Vec<String> {
    let mut dirty = Vec::new();
    for some in files.chunks(200) {
        let mut args = vec!["--literal-pathspecs", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--"];
        args.extend(some);
        if let Ok(output) = run("git", &args, root).await {
            dirty.extend(output.stdout.split('\0').filter_map(|entry| entry.get(3..)).map(str::to_string));
        }
    }
    dirty
}

async fn write_history(root: &Path, mut records: Vec<Record>) -> Result<(), String> {
    git::ensure_data_directory(root).await?;
    records.truncate(500);
    let file = records_file(root);
    let temporary = file.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&records).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())
}

async fn remember(root: &Path, record: &Record) -> Result<(), String> {
    let mut records = history(root);
    records.insert(0, record.clone());
    write_history(root, records).await
}

/// Keeps that an agent's changes were copied into the project's files.
pub async fn accepted(root: &Path, tab_id: &str, agent: &str, title: &str, files: Vec<String>) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    let target = branch_of(root).await.unwrap_or_default();
    let record = Record { tab_id: tab_id.to_string(), agent: agent.to_string(), title: short_title(title), branch: git::branch_name(tab_id), target, outcome: "accepted".to_string(), commit: String::new(), pushed: false, url: None, files, at: now_ms(), uncommitted: false };
    remember(root, &record).await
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

/// The agent's branch made ready to merge or push, and how to put it back if that does not happen.
struct Work {
    worktree: PathBuf,
    /// The last accepted commit, where the branch was.
    accepted: String,
    /// The commit with the agent's changes since then; the same as `accepted` without any.
    tip: String,
    /// What the branch brings to the target.
    files: Vec<String>,
}

impl Work {
    fn has_new_changes(&self) -> bool {
        self.tip != self.accepted
    }

    /// Puts the agent's changes back as they were (uncommitted) after a merge or push that failed.
    async fn undo(&self) {
        let _ = run("git", &["reset", "-q", "--hard", &self.tip], &self.worktree).await;
        if self.has_new_changes() {
            let _ = run("git", &["reset", "-q", "--soft", &self.accepted], &self.worktree).await;
            let _ = run("git", &["reset", "-q"], &self.worktree).await;
        }
    }
}

/// Commits the agent's changes on its branch, with what was accepted from it before and is not in
/// the target yet: one commit, by the user, instead of AGENTCode's "Changes accepted".
async fn commit_agent_changes(root: &Path, tab_id: &str, title: &str, agent: &str, target: &str) -> Result<Work, String> {
    let worktree = git::worktree_path(root, tab_id);
    if !worktree.exists() {
        return Err("This agent's worktree is gone".to_string());
    }
    git::gather_commits(root, tab_id).await?;
    let head = |worktree: PathBuf| async move { run_checked("git", &["rev-parse", "HEAD"], &worktree).await.map(|commit| commit.trim().to_string()) };
    let body = format!("Made by the agent {agent} in AGENTCode.");
    let commit = ["commit", "-q", "--no-verify", "-m", title, "-m", &body];
    let accepted = head(worktree.clone()).await?;
    run_checked("git", &["add", "-A"], &worktree).await?;
    if !run_checked("git", &["status", "--porcelain"], &worktree).await?.trim().is_empty() {
        run_checked("git", &commit, &worktree).await?;
    }
    let mut work = Work { tip: head(worktree.clone()).await?, accepted, worktree, files: Vec::new() };

    let branch = git::branch_name(tab_id);
    let base = git_value(&work.worktree, &["merge-base", target, &work.accepted]).await.unwrap_or_default();
    if !base.is_empty() && base != work.accepted {
        let earlier = names(&work.worktree, &format!("{base}..{}", work.accepted)).await;
        let mut same = vec!["--literal-pathspecs", "diff", "--quiet", work.accepted.as_str(), target, "--"];
        same.extend(earlier.iter().map(String::as_str));
        if run("git", &same, &work.worktree).await?.success {
            // The user committed what they accepted: only what came after is still to merge.
            if !work.has_new_changes() {
                return Err(format!("{branch} has nothing that {target} does not already have"));
            }
            if !run("git", &["rebase", "-q", "--no-verify", "--onto", target, &work.accepted], &work.worktree).await?.success {
                // The merge below says which files cannot be combined.
                let _ = run("git", &["rebase", "--abort"], &work.worktree).await;
            }
        } else {
            let authors = run_checked("git", &["log", "--format=%ae", &format!("{base}..{}", work.accepted)], &work.worktree).await?;
            let pushed = git_value(root, &["rev-parse", "--quiet", "--verify", &format!("refs/remotes/origin/{branch}")]).await.is_some();
            if !pushed && authors.lines().all(|author| author == git::COMMITTER_EMAIL) {
                run_checked("git", &["reset", "-q", "--soft", &base], &work.worktree).await?;
                if let Err(error) = run_checked("git", &commit, &work.worktree).await {
                    work.undo().await;
                    return Err(error);
                }
            }
        }
    }
    work.files = names(&work.worktree, &format!("{target}...HEAD")).await;
    Ok(work)
}

/// The files that differ in a range of commits.
async fn names(directory: &Path, range: &str) -> Vec<String> {
    let output = run("git", &["diff", "--name-only", "-z", "--no-renames", range], directory).await;
    output.map(|output| output.stdout.split('\0').filter(|name| !name.is_empty()).map(str::to_string).collect()).unwrap_or_default()
}

/// Copies of the branch's files that are in the project uncommitted, because they were accepted. git
/// does not merge over them, though it would write the same: they step aside for the merge.
struct Aside {
    root: PathBuf,
    /// What each file was; None for one that was deleted.
    files: Vec<(String, Option<KeptFile>)>,
}

type KeptFile = (Vec<u8>, std::fs::Permissions);

impl Aside {
    async fn take(root: &Path, work: &Work) -> Result<Self, String> {
        let mut aside = Self { root: root.to_path_buf(), files: Vec::new() };
        let names: Vec<&str> = work.files.iter().map(String::as_str).collect();
        for path in if names.is_empty() { Vec::new() } else { uncommitted(root, &names).await } {
            // Anything the user changed since stays, and stops the merge.
            if !git::same_as_branch(root, &work.worktree, &path).await {
                continue;
            }
            let file = root.join(&path);
            let kept = std::fs::read(&file).ok().zip(std::fs::metadata(&file).ok().map(|about| about.permissions()));
            aside.files.push((path.clone(), kept));
            let known = run("git", &["cat-file", "-e", &format!("HEAD:{path}")], root).await?.success;
            let cleared = if known {
                run_checked("git", &["--literal-pathspecs", "checkout", "-q", "HEAD", "--", &path], root).await.map(|_| ())
            } else {
                let _ = run("git", &["--literal-pathspecs", "rm", "-q", "--cached", "--ignore-unmatch", "-f", "--", &path], root).await;
                std::fs::remove_file(&file).map_err(|error| error.to_string())
            };
            if let Err(error) = cleared {
                aside.put_back();
                return Err(format!("Cannot prepare {path} for the merge, nothing was changed: {error}"));
            }
        }
        Ok(aside)
    }

    fn put_back(&self) {
        for (path, kept) in &self.files {
            let file = self.root.join(path);
            match kept {
                Some((bytes, permissions)) => {
                    if let Some(folder) = file.parent() {
                        let _ = std::fs::create_dir_all(folder);
                    }
                    let _ = std::fs::write(&file, bytes);
                    let _ = std::fs::set_permissions(&file, permissions.clone());
                }
                None => drop(std::fs::remove_file(&file)),
            }
        }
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
    let work = commit_agent_changes(root, tab_id, &title, agent, &target).await?;
    let ahead = git_value(root, &["rev-list", "--count", &format!("{target}..{branch}")]).await.unwrap_or_default();
    if ahead == "0" || ahead.is_empty() {
        work.undo().await;
        return Err(format!("{branch} has nothing that {target} does not already have"));
    }
    let aside = match Aside::take(root, &work).await {
        Ok(aside) => aside,
        Err(error) => {
            work.undo().await;
            return Err(error);
        }
    };

    let message = format!("Merge {title} ({branch})");
    let merged = run("git", &["merge", "--no-ff", "--no-edit", "-m", &message, &branch], root).await?;
    if !merged.success {
        let conflicts = git_value(root, &["diff", "--name-only", "--diff-filter=U"]).await;
        let _ = run("git", &["merge", "--abort"], root).await;
        aside.put_back();
        work.undo().await;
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
    let new_changes = work.has_new_changes();
    let record = Record { tab_id: tab_id.to_string(), agent: agent.to_string(), title, branch, target, outcome: "merged".to_string(), commit, pushed, url: None, files: work.files, at: now_ms(), uncommitted: false };
    // What was accepted from this agent went in with it.
    let mut records = history(root);
    let mut earlier = false;
    for old in records.iter_mut().filter(|old| old.tab_id == record.tab_id && old.outcome == "accepted") {
        *old = Record { title: old.title.clone(), files: old.files.clone(), ..record.clone() };
        earlier = true;
    }
    if new_changes || !earlier {
        records.insert(0, record.clone());
    }
    write_history(root, records).await?;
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
    let work = commit_agent_changes(root, tab_id, &title, agent, &target).await?;

    let pushed = run("git", &["push", "-u", "origin", &branch], root).await?;
    if !pushed.success {
        work.undo().await;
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
    let commit = git_value(&work.worktree, &["rev-parse", "--short", "HEAD"]).await.unwrap_or_default();
    let record = Record { tab_id: tab_id.to_string(), agent: agent.to_string(), title, branch, target, outcome: "github".to_string(), commit, pushed: true, url, files: work.files, at: now_ms(), uncommitted: false };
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

    /// Accepts as the accept_agent command does.
    async fn accept(root: &Path, worktree: &Path, tab_id: &str, title: &str) {
        let applied = git::apply_to_root(root, worktree, false).await.unwrap();
        assert!(applied.conflicts.is_empty(), "{:?}", applied.conflicts);
        git::commit_worktree(worktree).await.unwrap();
        git::remember_starting_point(root, tab_id).await.unwrap();
        accepted(root, tab_id, "Optimizer", title, applied.applied).await.unwrap();
    }

    #[tokio::test]
    async fn accepted_changes_can_be_merged_after() {
        let root = repository("accept_merge").await;
        let worktree = agent_edits(&root, "optimizer-4").await;
        accept(&root, &worktree, "optimizer-4", "Return the depth").await;
        let kept = history_now(&root).await;
        assert_eq!((kept[0].outcome.as_str(), kept[0].uncommitted, kept[0].files.len()), ("accepted", true, 2));

        // The agent goes on, and the user merges all of it.
        tokio::fs::write(worktree.join("README.md"), "book, with depth\n").await.unwrap();
        let merged = merge(&root, "optimizer-4", "Optimizer", "Describe the depth", false).await.unwrap();
        assert_eq!(merged.record.files, vec!["README.md".to_string(), "src/book.cpp".to_string(), "src/level.hpp".to_string()]);
        assert!(tokio::fs::read_to_string(root.join("src/book.cpp")).await.unwrap().contains("return 1;"));
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "book, with depth\n");
        assert!(run_checked("git", &["status", "--porcelain"], &root).await.unwrap().trim().is_empty(), "nothing is left uncommitted");
        let log = run_checked("git", &["log", "--topo-order", "--format=%an|%s"], &root).await.unwrap();
        assert_eq!(log.lines().collect::<Vec<_>>(), vec!["Arthur|Merge Describe the depth (agentic/optimizer-4)", "Arthur|Describe the depth", "Arthur|initial"]);
        let records = history_now(&root).await;
        assert_eq!(records.iter().map(|record| (record.title.as_str(), record.outcome.as_str(), record.uncommitted)).collect::<Vec<_>>(), vec![("Describe the depth", "merged", false), ("Return the depth", "merged", false)]);
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn only_accepted_changes_merge_too() {
        let root = repository("accepted_only").await;
        let worktree = agent_edits(&root, "optimizer-5").await;
        tokio::fs::remove_file(worktree.join("README.md")).await.unwrap();
        accept(&root, &worktree, "optimizer-5", "Return the depth").await;
        // Staged or not is the same.
        run_checked("git", &["add", "src/level.hpp"], &root).await.unwrap();
        merge(&root, "optimizer-5", "Optimizer", "Return the depth", false).await.unwrap();
        assert!(run_checked("git", &["status", "--porcelain"], &root).await.unwrap().trim().is_empty());
        assert!(root.join("src/level.hpp").is_file() && !root.join("README.md").exists());
        let records = history_now(&root).await;
        assert_eq!((records.len(), records[0].outcome.as_str()), (1, "merged"), "the accepted card becomes the merged one");
        assert!(merge(&root, "optimizer-5", "Optimizer", "Again", false).await.unwrap_err().contains("nothing"));
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn a_merge_that_fails_leaves_accepted_files_in_the_project() {
        let root = repository("accepted_dirty").await;
        let worktree = agent_edits(&root, "optimizer-6").await;
        accept(&root, &worktree, "optimizer-6", "Return the depth").await;
        // The user goes on from one of the accepted files.
        tokio::fs::write(root.join("src/book.cpp"), "int depth()\n{\n    return 3;\n}\n").await.unwrap();
        tokio::fs::write(worktree.join("src/level.hpp"), "#pragma once\nstruct Level {};\n").await.unwrap();
        let error = merge(&root, "optimizer-6", "Optimizer", "Levels", false).await.unwrap_err();
        assert!(error.contains("src/book.cpp") && error.contains("Commit or stash"), "{error}");
        assert!(tokio::fs::read_to_string(root.join("src/book.cpp")).await.unwrap().contains("return 3;"));
        assert_eq!(tokio::fs::read_to_string(root.join("src/level.hpp")).await.unwrap(), "#pragma once\n");
        let changed = git::changed_files(&worktree).await.unwrap();
        assert_eq!(changed.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), vec!["src/level.hpp"], "the agent's new changes are still to decide on");
        assert!(history_now(&root).await[0].uncommitted);
        let _ = tokio::fs::remove_dir_all(root).await;
    }

    #[tokio::test]
    async fn changes_after_a_commit_by_hand_merge_without_conflicts() {
        let root = repository("by_hand").await;
        let worktree = agent_edits(&root, "optimizer-7").await;
        accept(&root, &worktree, "optimizer-7", "Return the depth").await;
        run_checked("git", &["add", "-A", "src"], &root).await.unwrap();
        run_checked("git", &["commit", "-q", "-m", "depth, by hand"], &root).await.unwrap();
        assert!(!history_now(&root).await[0].uncommitted, "the user committed it");
        assert!(merge(&root, "optimizer-7", "Optimizer", "Again", false).await.unwrap_err().contains("nothing"));

        // The same line again, on top of what was accepted.
        tokio::fs::write(worktree.join("src/book.cpp"), "int depth()\n{\n    return 2;\n}\n").await.unwrap();
        merge(&root, "optimizer-7", "Optimizer", "Return two", false).await.unwrap();
        assert!(tokio::fs::read_to_string(root.join("src/book.cpp")).await.unwrap().contains("return 2;"));
        assert!(run_checked("git", &["status", "--porcelain"], &root).await.unwrap().trim().is_empty());
        git::gather_commits(&root, "optimizer-7").await.unwrap();
        assert!(git::changed_files(&worktree).await.unwrap().is_empty());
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
