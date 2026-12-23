//! Every agent tab works in its own git worktree, so agents never edit the same files
//! and the user's working tree stays untouched until they accept a result.

use crate::process::{self, run, run_checked};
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

/// Whether agents can work in a project: they need git and a repository with a commit to start from.
#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum RepositoryState {
    /// A repository with at least one commit.
    Ready,
    /// A repository without a commit yet.
    Empty,
    /// Not a git repository.
    None,
    /// git is not installed.
    Missing,
}

pub async fn repository_state(root: &Path) -> RepositoryState {
    let Ok(inside) = run("git", &["rev-parse", "--is-inside-work-tree"], root).await else {
        return RepositoryState::Missing;
    };
    if !inside.success || inside.stdout.trim() != "true" {
        return RepositoryState::None;
    }
    match run("git", &["rev-parse", "--verify", "--quiet", "HEAD"], root).await {
        Ok(head) if head.success => RepositoryState::Ready,
        _ => RepositoryState::Empty,
    }
}

/// What a new repository leaves out, besides the folders the project's languages build into.
const SET_UP_GITIGNORE: &str = "# Secrets\n.env\n.env.*\n!.env.example\n*.key\n*.pem\n*.p12\n*.pfx\n\n# Logs and system files\n*.log\n.DS_Store\nThumbs.db\n";

/// The .gitignore of a project set up by AGENTCode: secrets, logs, and the folders of `ignore_dirs`
/// (dependencies and build output of the project's languages, from their profiles).
pub fn set_up_gitignore(ignore_dirs: &[String]) -> String {
    let mut folders: Vec<&str> = ignore_dirs
        .iter()
        .map(|folder| folder.trim().trim_matches('/'))
        .filter(|folder| !folder.is_empty() && folder.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')))
        .collect();
    folders.sort_unstable();
    folders.dedup();
    let mut text = String::new();
    if !folders.is_empty() {
        text.push_str("# Dependencies and build output\n");
        for folder in folders {
            text.push_str(folder);
            text.push_str("/\n");
        }
        text.push('\n');
    }
    text.push_str(SET_UP_GITIGNORE);
    text
}

/// Makes a project ready for agents: `git init` when it is not a repository, a .gitignore when it
/// has none (an existing one is kept), and a first commit with the project's files. Returns how
/// many files the commit has. Nothing is pushed anywhere.
pub async fn set_up(root: &Path, ignore_dirs: &[String]) -> Result<usize, String> {
    set_up_with(root, ignore_dirs, &[]).await
}

async fn set_up_with(root: &Path, ignore_dirs: &[String], config: &[&str]) -> Result<usize, String> {
    let state = repository_state(root).await;
    match state {
        RepositoryState::Missing => return Err("git is not installed. Install it from https://git-scm.com, then open the project again.".to_string()),
        RepositoryState::Ready => return Err("This project already has a git repository with commits.".to_string()),
        RepositoryState::None | RepositoryState::Empty => {}
    }
    // Every commit carries a name and an email: checked first, so nothing is left half done.
    if config.is_empty() {
        let name = run("git", &["config", "user.name"], root).await.ok().filter(|output| output.success && !output.stdout.trim().is_empty());
        let email = run("git", &["config", "user.email"], root).await.ok().filter(|output| output.success && !output.stdout.trim().is_empty());
        if name.is_none() || email.is_none() {
            return Err("git does not know your name and email yet, which every commit carries. Set them once in a terminal, then try again:\ngit config --global user.name \"Your Name\"\ngit config --global user.email you@example.com".to_string());
        }
    }
    if state == RepositoryState::None && run_checked("git", &["init", "-q", "-b", "main"], root).await.is_err() {
        // git before 2.28 has no -b: its default branch name.
        run_checked("git", &["init", "-q"], root).await?;
    }
    let ignore_file = root.join(".gitignore");
    if !ignore_file.exists() {
        tokio::fs::write(&ignore_file, set_up_gitignore(ignore_dirs))
            .await
            .map_err(|error| format!("Cannot write .gitignore: {error}"))?;
    }
    run_checked("git", &["add", "-A"], root).await?;
    let mut commit: Vec<&str> = config.to_vec();
    commit.extend(["commit", "-q", "--allow-empty", "-m", "Initial commit"]);
    run_checked("git", &commit, root).await?;
    let files = run_checked("git", &["ls-files"], root).await?;
    Ok(files.lines().filter(|line| !line.is_empty()).count())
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

/// A branch of the project, for the branch menu of the title bar.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    /// "main", or "origin/feature" for a branch only on a remote.
    pub name: String,
    pub remote: bool,
    pub current: bool,
    /// The last commit: its subject and when, as git says it ("3 days ago").
    pub subject: String,
    pub when: String,
    /// Commits not pushed and not pulled yet, for a local branch that follows a remote one.
    pub ahead: u32,
    pub behind: u32,
}

/// The project's branches: local ones first (most recent first), then those only on a remote.
/// Agents' branches (agentic/...) are left out: they belong to the agents.
pub async fn branches(root: &Path) -> Result<Vec<Branch>, String> {
    let format = "%(refname)%00%(HEAD)%00%(contents:subject)%00%(committerdate:relative)%00%(upstream:track,nobracket)";
    let output = run_checked("git", &["for-each-ref", "--sort=-committerdate", &format!("--format={format}"), "refs/heads", "refs/remotes"], root).await?;
    let mut local = Vec::new();
    let mut remote = Vec::new();
    for line in output.lines() {
        let fields: Vec<&str> = line.split('\0').collect();
        let [reference, head, subject, when, track] = fields[..] else { continue };
        let number = |word: &str| track.split(',').find_map(|part| part.trim().strip_prefix(word)).and_then(|count| count.trim().parse().ok()).unwrap_or(0);
        if let Some(name) = reference.strip_prefix("refs/heads/") {
            if name.starts_with("agentic/") {
                continue;
            }
            local.push(Branch { name: name.to_string(), remote: false, current: head == "*", subject: subject.to_string(), when: when.to_string(), ahead: number("ahead "), behind: number("behind ") });
        } else if let Some(name) = reference.strip_prefix("refs/remotes/") {
            if name.ends_with("/HEAD") || name.split_once('/').is_some_and(|(_, branch)| branch.starts_with("agentic/")) {
                continue;
            }
            remote.push(Branch { name: name.to_string(), remote: true, current: false, subject: subject.to_string(), when: when.to_string(), ahead: 0, behind: 0 });
        }
    }
    // A remote branch that has a local branch of the same name is that one.
    remote.retain(|branch| {
        let short = branch.name.split_once('/').map(|(_, name)| name).unwrap_or(&branch.name);
        !local.iter().any(|candidate| candidate.name == short)
    });
    local.extend(remote);
    Ok(local)
}

/// The files git names after "would be overwritten by checkout:" (or by merge), and untracked
/// files it would overwrite.
pub(crate) fn files_in_the_way(stderr: &str) -> Vec<String> {
    let mut files = Vec::new();
    let mut listing = false;
    for line in stderr.lines() {
        if line.contains("would be overwritten by") || line.contains("untracked working tree files would be") {
            listing = true;
            continue;
        }
        if listing {
            match line.strip_prefix('\t') {
                Some(file) => files.push(file.trim().to_string()),
                None => listing = false,
            }
        }
    }
    files
}

/// Switches the project to another branch: a local one, one only on a remote (a local branch that
/// follows it is made), or a new one from the current commit. Uncommitted changes that the switch
/// would overwrite stop it, and nothing changes.
pub async fn switch_branch(root: &Path, name: &str, create: bool) -> Result<String, String> {
    let name = name.trim();
    let valid = run("git", &["check-ref-format", "--branch", name], root).await?;
    if name.is_empty() || name.starts_with('-') || !valid.success {
        return Err(format!("\"{name}\" is not a valid branch name"));
    }
    let local = run("git", &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")], root).await?.success;
    let remote = !create && !local && run("git", &["show-ref", "--verify", "--quiet", &format!("refs/remotes/{name}")], root).await?.success;
    let output = if create {
        run("git", &["switch", "-c", name], root).await?
    } else if remote {
        run("git", &["switch", "--track", name], root).await?
    } else {
        run("git", &["switch", name], root).await?
    };
    if output.success {
        return Ok(current_branch(root).await.unwrap_or_else(|| name.to_string()));
    }
    let files = files_in_the_way(&output.stderr);
    if !files.is_empty() {
        return Err(format!("You have changes of your own to {} that are not committed, and switching would overwrite them. Commit or stash them first; nothing was changed.", files.join(", ")));
    }
    if output.stderr.contains("already exists") {
        return Err(format!("A branch named {name} already exists"));
    }
    Err(format!("git could not switch to {name}: {}", output.stderr.trim()))
}

pub async fn create_worktree(root: &Path, tab_id: &str) -> Result<PathBuf, String> {
    validate_tab_id(tab_id)?;
    ensure_data_directory(root).await?;
    run_checked("git", &["rev-parse", "--verify", "HEAD"], root)
        .await
        .map_err(|_| "Agents work in git worktrees, so the project needs a git repository with at least one commit. Use Set up git in the Agents panel.".to_string())?;

    let path = worktree_path(root, tab_id);
    if path.exists() {
        // Made by a version that did not keep it: what the agent commits from now on is seen.
        if starting_point(root, tab_id).await.is_none() {
            remember_starting_point(root, tab_id).await?;
        }
        return Ok(path);
    }
    let path_text = path.to_string_lossy().into_owned();
    run_checked(
        "git",
        &["worktree", "add", "-b", &branch_name(tab_id), &path_text, "HEAD"],
        root,
    )
    .await?;
    remember_starting_point(root, tab_id).await?;
    Ok(path)
}

/// Keeps the commit an agent's changes are counted from: where its worktree began, then each state
/// the user accepted. Outside the worktree, so it is not among the files the agent works on.
fn starting_point_file(root: &Path, tab_id: &str) -> PathBuf {
    data_directory(root).join("agents").join(tab_id).join("starting-point")
}

async fn starting_point(root: &Path, tab_id: &str) -> Option<String> {
    let text = tokio::fs::read_to_string(starting_point_file(root, tab_id)).await.ok()?;
    let commit = text.trim();
    let known = !commit.is_empty() && run("git", &["cat-file", "-e", &format!("{commit}^{{commit}}")], root).await.ok()?.success;
    known.then(|| commit.to_string())
}

async fn write_starting_point(root: &Path, tab_id: &str, commit: &str) -> Result<(), String> {
    let file = starting_point_file(root, tab_id);
    if let Some(folder) = file.parent() {
        tokio::fs::create_dir_all(folder).await.map_err(|error| error.to_string())?;
    }
    tokio::fs::write(&file, commit).await.map_err(|error| format!("Cannot write {}: {error}", file.display()))
}

/// The worktree's last commit is accepted: the agent's next changes are counted from it.
pub async fn remember_starting_point(root: &Path, tab_id: &str) -> Result<(), String> {
    let head = run_checked("git", &["rev-parse", "HEAD"], &worktree_path(root, tab_id)).await?;
    write_starting_point(root, tab_id, head.trim()).await
}

/// An agent may commit what it did, or switch to a branch of its own. Everything here looks at what
/// is not committed, so such work would miss the diff, the scope and the review, and still be merged.
/// This turns the agent's own commits back into changes: its branch returns to the last accepted
/// commit and the files stay as they are. Call it before reading an agent's changes, never while the
/// agent works.
pub async fn gather_commits(root: &Path, tab_id: &str) -> Result<(), String> {
    validate_tab_id(tab_id)?;
    let worktree = worktree_path(root, tab_id);
    if !worktree.exists() {
        return Ok(());
    }
    // Without it, git would take the worktree for a folder of the project and change the user's branch.
    if !worktree.join(".git").is_file() {
        return Err(format!("{} is no longer a git worktree", worktree.display()));
    }
    let Some(mut start) = starting_point(root, tab_id).await else { return Ok(()) };
    let reference = format!("refs/heads/{}", branch_name(tab_id));
    let head = run("git", &["rev-parse", "--quiet", "--verify", "HEAD"], &worktree).await?.stdout.trim().to_string();
    let on_its_branch = run("git", &["symbolic-ref", "--quiet", "HEAD"], &worktree).await?.stdout.trim() == reference;
    if on_its_branch && head == start {
        return Ok(());
    }

    // The agent took in newer commits of the project's branch (a merge or a rebase), or the user
    // merged its branch by hand: what the project already has is not the agent's change.
    if let Ok(project) = run_checked("git", &["rev-parse", "HEAD"], root).await {
        let shared = run("git", &["merge-base", &head, project.trim()], root).await?.stdout.trim().to_string();
        if !shared.is_empty() && shared != start && run("git", &["merge-base", "--is-ancestor", &start, &shared], root).await?.success {
            write_starting_point(root, tab_id, &shared).await?;
            start = shared;
        }
    }
    if on_its_branch && head == start {
        return Ok(());
    }

    let _ = run("git", &["rebase", "--quit"], &worktree).await; // Only if it stopped in the middle of one.
    run_checked("git", &["update-ref", &reference, &start], &worktree).await?;
    run_checked("git", &["symbolic-ref", "HEAD", &reference], &worktree).await?;
    // -N keeps the files it added known to git, also those .gitignore would hide.
    run_checked("git", &["reset", "-q", "-N", &start], &worktree).await.map(|_| ())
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
    let path = worktree_path(root, tab_id);
    if path.exists() {
        run_checked("git", &["worktree", "remove", "--force", &path.to_string_lossy()], root).await?;
    } else {
        // An agent that was never sent a message has none; one deleted by hand is forgotten.
        let _ = run("git", &["worktree", "prune"], root).await;
    }
    // The branch only exists for edit runs; a missing branch is fine.
    let _ = run("git", &["branch", "-D", &branch_name(tab_id)], root).await;
    let _ = tokio::fs::remove_file(starting_point_file(root, tab_id)).await;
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

/// Files changed in a worktree relative to HEAD, with both versions for the diff view. A renamed
/// file is a deleted one and an added one, so accepting it also removes the old name.
pub async fn changed_files(worktree: &Path) -> Result<Vec<ChangedFile>, String> {
    let status = run_checked(
        "git",
        &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
        worktree,
    )
    .await?;

    let mut files = Vec::new();
    for entry in status.split('\0').filter(|entry| entry.len() > 3) {
        let code = &entry[..2];
        let path = entry[3..].to_string();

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

/// Text with Windows line endings is the same as without them: which ones a file has on disk is up
/// to git (core.autocrlf, the default of Git for Windows). Anything with a NUL byte is compared as it is.
fn same_content(left: &[u8], right: &[u8]) -> bool {
    fn without_returns(bytes: &[u8]) -> impl Iterator<Item = u8> + '_ {
        bytes.iter().enumerate().filter(|(index, byte)| **byte != b'\r' || bytes.get(index + 1) != Some(&b'\n')).map(|(_, byte)| *byte)
    }
    left == right || (!left.contains(&0) && !right.contains(&0) && without_returns(left).eq(without_returns(right)))
}

/// The bytes of a file in the worktree's last commit: as stored, or (`filters`) as a checkout writes it.
async fn committed_bytes(worktree: &Path, path: &str, filters: bool) -> Option<Vec<u8>> {
    let how = if filters { "--filters" } else { "blob" };
    let output = process::command("git", worktree).args(["cat-file", how, &format!("HEAD:{path}")]).output().await.ok()?;
    output.status.success().then_some(output.stdout)
}

/// Whether the project's copy of a file is what the agent's branch has (also when neither has it).
pub async fn same_as_branch(root: &Path, worktree: &Path, path: &str) -> bool {
    let current = tokio::fs::read(root.join(path)).await.ok();
    for filters in [false, true] {
        match (&current, committed_bytes(worktree, path, filters).await) {
            (Some(current), Some(committed)) if same_content(current, &committed) => return true,
            (None, None) => return !root.join(path).exists(),
            _ => {}
        }
    }
    false
}

/// Whether accepting this file would overwrite something of the user's: their copy is neither what
/// the agent started from nor already what the agent made of it.
async fn is_conflict(root: &Path, worktree: &Path, file: &ChangedFile) -> bool {
    let current = tokio::fs::read(root.join(&file.path)).await.ok();
    let Some(current) = current else {
        // Gone: fine when it was to be deleted or is new; a conflict when the agent changed it.
        return file.status == "modified" || root.join(&file.path).exists();
    };
    if file.status != "deleted" {
        if let Ok(new) = tokio::fs::read(worktree.join(&file.path)).await {
            if same_content(&current, &new) {
                return false;
            }
        }
    }
    if file.status == "added" {
        return true;
    }
    for filters in [false, true] {
        if committed_bytes(worktree, &file.path, filters).await.is_some_and(|original| same_content(&current, &original)) {
            return false;
        }
    }
    true
}

/// Copies an agent's changes into the user's working tree: all of them, or none when the user changed
/// one of these files since HEAD and force is not set (the result then names those files).
pub async fn apply_to_root(root: &Path, worktree: &Path, force: bool) -> Result<ApplyResult, String> {
    let files = changed_files(worktree).await?;
    let mut result = ApplyResult {
        applied: Vec::new(),
        conflicts: Vec::new(),
    };
    if !force {
        for file in &files {
            if is_conflict(root, worktree, file).await {
                result.conflicts.push(file.path.clone());
            }
        }
        if !result.conflicts.is_empty() {
            return Ok(result);
        }
    }

    for file in files {
        let target = root.join(&file.path);
        if file.status == "deleted" {
            match tokio::fs::remove_file(&target).await {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(format!("Cannot delete {}: {error}", file.path)),
                _ => {}
            }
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

/// Who commits what was accepted, on the agent's own branch.
pub const COMMITTER_EMAIL: &str = "agentic-ide@localhost";
const COMMITTER: [&str; 4] = ["-c", "user.name=AGENTCode", "-c", "user.email=agentic-ide@localhost"];

/// Accepted changes become the agent's new starting point: they are committed on its branch, so
/// its next diff shows only what it changes after this.
pub async fn commit_worktree(worktree: &Path) -> Result<(), String> {
    run_checked("git", &["add", "-A"], worktree).await?;
    if run_checked("git", &["status", "--porcelain"], worktree).await?.trim().is_empty() {
        return Ok(());
    }
    let mut args: Vec<&str> = COMMITTER.to_vec();
    args.extend(["commit", "-q", "--no-verify", "-m", "Changes accepted in AGENTCode"]);
    run_checked("git", &args, worktree).await.map(|_| ())
}

/// Throws away what an agent changed since its last accepted state.
pub async fn reset_worktree(worktree: &Path) -> Result<(), String> {
    run_checked("git", &["reset", "-q", "--hard", "HEAD"], worktree).await?;
    run_checked("git", &["clean", "-q", "-f", "-d"], worktree).await.map(|_| ())
}

/// Whether a changed file is inside an agent's files and folders; an empty list is the whole project.
pub fn in_scope(path: &str, scope: &[String]) -> bool {
    scope.is_empty()
        || scope.iter().any(|entry| {
            let entry = entry.trim_end_matches('/');
            path == entry || path.strip_prefix(entry).is_some_and(|rest| rest.starts_with('/'))
        })
}

/// Puts back the files an agent changed outside its files and folders: a changed or deleted file
/// gets its last accepted text again, a new file is removed. Returns the files put back.
pub async fn undo_outside_scope(worktree: &Path, scope: &[String]) -> Result<Vec<String>, String> {
    if scope.is_empty() {
        return Ok(Vec::new());
    }
    let mut undone = Vec::new();
    for file in changed_files(worktree).await? {
        if in_scope(&file.path, scope) {
            continue;
        }
        // Staged by the agent (git add): unstaged first, so the file is only in the folder.
        let _ = run("git", &["reset", "-q", "HEAD", "--", &file.path], worktree).await;
        if run_checked("git", &["cat-file", "-e", &format!("HEAD:{}", file.path)], worktree).await.is_ok() {
            run_checked("git", &["checkout", "-q", "HEAD", "--", &file.path], worktree).await?;
        } else {
            let target = worktree.join(&file.path);
            tokio::fs::remove_file(&target)
                .await
                .map_err(|error| format!("Cannot remove {}: {error}", file.path))?;
            // Folders the agent made for it go too, as long as they are empty.
            let mut folder = target.parent();
            while let Some(current) = folder {
                if current == worktree || tokio::fs::remove_dir(current).await.is_err() {
                    break;
                }
                folder = current.parent();
            }
        }
        undone.push(file.path);
    }
    Ok(undone)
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
    async fn branches_are_listed_and_switched() {
        let root = temporary_repository("switch").await;
        let commit = |message: &'static str| vec!["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-am", message];
        run_checked("git", &["branch", "-M", "main"], &root).await.unwrap();
        run_checked("git", &["switch", "-q", "-c", "feature/stats"], &root).await.unwrap();
        tokio::fs::write(root.join("README.md"), "stats\n").await.unwrap();
        run_checked("git", &commit("Add stats"), &root).await.unwrap();
        run_checked("git", &["switch", "-q", "main"], &root).await.unwrap();
        create_worktree(&root, "agent-1").await.unwrap();

        let list = branches(&root).await.unwrap();
        let names: Vec<&str> = list.iter().map(|branch| branch.name.as_str()).collect();
        assert_eq!(names.len(), 2, "agents' branches are left out: {names:?}");
        assert!(names.contains(&"main") && names.contains(&"feature/stats"));
        assert!(list.iter().find(|branch| branch.name == "main").unwrap().current);
        assert_eq!(list.iter().find(|branch| branch.name == "feature/stats").unwrap().subject, "Add stats");

        assert_eq!(switch_branch(&root, "feature/stats", false).await.unwrap(), "feature/stats");
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "stats\n");
        assert_eq!(switch_branch(&root, "fix/depth", true).await.unwrap(), "fix/depth");
        assert!(switch_branch(&root, "fix/depth", true).await.unwrap_err().contains("already exists"));
        assert!(switch_branch(&root, "bad name..", true).await.unwrap_err().contains("not a valid"));

        // Uncommitted changes that would be overwritten stop the switch; nothing changes.
        switch_branch(&root, "main", false).await.unwrap();
        tokio::fs::write(root.join("README.md"), "my work\n").await.unwrap();
        let error = switch_branch(&root, "feature/stats", false).await.unwrap_err();
        assert!(error.contains("README.md") && error.contains("Commit or stash"), "{error}");
        assert_eq!(current_branch(&root).await.as_deref(), Some("main"));
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "my work\n");
        let _ = remove_worktree(&root, "agent-1").await;
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn a_branch_only_on_the_remote_is_listed_and_tracked() {
        let origin = temporary_repository("origin").await;
        run_checked("git", &["branch", "-M", "main"], &origin).await.unwrap();
        run_checked("git", &["branch", "release"], &origin).await.unwrap();
        let clone = std::env::temp_dir().join(format!("agentic_ide_git_clone_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&clone).await;
        run_checked("git", &["clone", "-q", &origin.to_string_lossy(), &clone.to_string_lossy()], &origin).await.unwrap();

        let list = branches(&clone).await.unwrap();
        let names: Vec<&str> = list.iter().map(|branch| branch.name.as_str()).collect();
        assert_eq!(names, vec!["main", "origin/release"], "origin/main is main, origin/HEAD is left out");
        assert!(list[1].remote);
        assert_eq!(switch_branch(&clone, "origin/release", false).await.unwrap(), "release");
        let upstream = run_checked("git", &["rev-parse", "--abbrev-ref", "release@{upstream}"], &clone).await.unwrap();
        assert_eq!(upstream.trim(), "origin/release");
        let _ = tokio::fs::remove_dir_all(&origin).await;
        let _ = tokio::fs::remove_dir_all(&clone).await;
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
    async fn one_conflict_leaves_the_whole_project_as_it_was() {
        let root = temporary_repository("all_or_nothing").await;
        let worktree = create_worktree(&root, "partial-1").await.unwrap();
        tokio::fs::write(worktree.join("README.md"), "agent\n").await.unwrap();
        tokio::fs::write(worktree.join("a_new_file.txt"), "agent\n").await.unwrap();
        tokio::fs::write(worktree.join("src/main.cpp"), "agent\n").await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "mine\n").await.unwrap();

        let result = apply_to_root(&root, &worktree, false).await.unwrap();
        assert_eq!(result.conflicts, vec!["src/main.cpp".to_string()]);
        assert!(result.applied.is_empty());
        assert_eq!(tokio::fs::read_to_string(root.join("README.md")).await.unwrap(), "demo\n");
        assert!(!root.join("a_new_file.txt").exists());

        // What the user already took over by hand is not a conflict.
        tokio::fs::write(root.join("src/main.cpp"), "agent\n").await.unwrap();
        tokio::fs::write(root.join("a_new_file.txt"), "agent\n").await.unwrap();
        let result = apply_to_root(&root, &worktree, false).await.unwrap();
        assert!(result.conflicts.is_empty(), "{:?}", result.conflicts);
        assert_eq!(result.applied.len(), 3);
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn line_endings_and_large_files_are_not_conflicts() {
        let root = temporary_repository("crlf").await;
        // A file over the size shown in the diff, and one committed with Windows line endings.
        let large = "0123456789abcde\n".repeat(80_000);
        tokio::fs::write(root.join("large.txt"), &large).await.unwrap();
        tokio::fs::write(root.join("committed_crlf.txt"), "one\r\ntwo\r\n").await.unwrap();
        commit_all(&root, "more files").await;
        // As Git for Windows is set up: files are checked out with \r\n.
        run_checked("git", &["config", "core.autocrlf", "true"], &root).await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "int main()\r\n{\r\n    return 0;\r\n}\r\n").await.unwrap();
        let worktree = create_worktree(&root, "windows-1").await.unwrap();
        assert!(tokio::fs::read_to_string(worktree.join("src/main.cpp")).await.unwrap().contains("\r\n"));
        for (path, text) in [("src/main.cpp", "int main()\r\n{\r\n    return 1;\r\n}\r\n"), ("committed_crlf.txt", "one\r\nthree\r\n"), ("large.txt", &format!("{large}more\n"))] {
            tokio::fs::write(worktree.join(path), text).await.unwrap();
        }

        let result = apply_to_root(&root, &worktree, false).await.unwrap();
        assert!(result.conflicts.is_empty(), "{:?}", result.conflicts);
        assert_eq!(result.applied.len(), 3);
        assert!(tokio::fs::read_to_string(root.join("src/main.cpp")).await.unwrap().contains("return 1"));
        assert!(tokio::fs::read_to_string(root.join("large.txt")).await.unwrap().ends_with("more\n"));

        // A change of the user's to the large file is still one.
        tokio::fs::write(root.join("large.txt"), "mine\n").await.unwrap();
        assert_eq!(apply_to_root(&root, &worktree, false).await.unwrap().conflicts, vec!["large.txt".to_string()]);
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn an_agent_without_a_worktree_is_removed_quietly() {
        let root = temporary_repository("never_started").await;
        remove_worktree(&root, "idle-1").await.unwrap();
        create_worktree(&root, "idle-2").await.unwrap();
        tokio::fs::remove_dir_all(worktree_path(&root, "idle-2")).await.unwrap();
        remove_worktree(&root, "idle-2").await.unwrap();
        assert!(!run_checked("git", &["branch", "--list"], &root).await.unwrap().contains("idle-2"));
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
    #[test]
    fn scope_covers_its_folders_and_files() {
        let scope = vec!["src/net".to_string(), "README.md".to_string()];
        assert!(in_scope("src/net/socket.cpp", &scope));
        assert!(in_scope("src/net", &scope));
        assert!(in_scope("README.md", &scope));
        assert!(!in_scope("src/network.cpp", &scope), "a folder is not a name prefix");
        assert!(!in_scope("src/main.cpp", &scope));
        assert!(!in_scope("docs/README.md", &scope));
        assert!(in_scope("anything", &[]), "no list is the whole project");
        assert!(in_scope("src/net/a.cpp", &["src/net/".to_string()]));
    }

    #[tokio::test]
    async fn changes_outside_the_scope_are_undone() {
        let root = temporary_repository("scope").await;
        let worktree = create_worktree(&root, "scoped-1").await.unwrap();
        tokio::fs::create_dir_all(worktree.join("docs/notes")).await.unwrap();
        tokio::fs::write(worktree.join("src/main.cpp"), "int main()\n{\n    return 1;\n}\n").await.unwrap();
        tokio::fs::write(worktree.join("src/util.hpp"), "#pragma once\n").await.unwrap();
        tokio::fs::write(worktree.join("docs/notes/plan.md"), "plan\n").await.unwrap();
        tokio::fs::remove_file(worktree.join("README.md")).await.unwrap();
        run_checked("git", &["add", "docs"], &worktree).await.unwrap();

        let mut undone = undo_outside_scope(&worktree, &["src".to_string()]).await.unwrap();
        undone.sort();
        assert_eq!(undone, vec!["README.md", "docs/notes/plan.md"]);
        assert_eq!(tokio::fs::read_to_string(worktree.join("README.md")).await.unwrap(), "demo\n");
        assert!(!worktree.join("docs").exists(), "the folders made for the new file are removed");
        let mut left: Vec<String> = changed_files(&worktree).await.unwrap().into_iter().map(|file| file.path).collect();
        left.sort();
        assert_eq!(left, vec!["src/main.cpp", "src/util.hpp"], "changes inside the scope stay");

        assert!(undo_outside_scope(&worktree, &[]).await.unwrap().is_empty(), "no list keeps everything");
        let _ = remove_worktree(&root, "scoped-1").await;
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    async fn commit_all(directory: &Path, message: &str) {
        run_checked("git", &["add", "-A"], directory).await.unwrap();
        run_checked("git", &["-c", "user.name=agent", "-c", "user.email=agent@example.com", "commit", "-q", "-m", message], directory).await.unwrap();
    }

    async fn summary(worktree: &Path) -> Vec<(String, String)> {
        let mut files: Vec<(String, String)> = changed_files(worktree).await.unwrap().into_iter().map(|file| (file.path, file.status)).collect();
        files.sort();
        files
    }

    fn pairs(files: &[(&str, &str)]) -> Vec<(String, String)> {
        files.iter().map(|(path, status)| (path.to_string(), status.to_string())).collect()
    }

    #[tokio::test]
    async fn what_an_agent_commits_itself_is_still_its_change() {
        let root = temporary_repository("own_commits").await;
        let worktree = create_worktree(&root, "committer-1").await.unwrap();
        let accepted = run_checked("git", &["rev-parse", "HEAD"], &worktree).await.unwrap();

        // Two commits, the second on a branch of its own, with a rename and a file git ignores.
        tokio::fs::write(worktree.join("src/main.cpp"), "int main()\n{\n    return 1;\n}\n").await.unwrap();
        commit_all(&worktree, "first").await;
        run_checked("git", &["switch", "-q", "-c", "my-feature"], &worktree).await.unwrap();
        run_checked("git", &["mv", "README.md", "READ.md"], &worktree).await.unwrap();
        tokio::fs::write(worktree.join(".gitignore"), "*.log\n").await.unwrap();
        tokio::fs::write(worktree.join("kept.log"), "kept\n").await.unwrap();
        run_checked("git", &["add", "-f", "kept.log"], &worktree).await.unwrap();
        commit_all(&worktree, "second").await;
        assert!(changed_files(&worktree).await.unwrap().is_empty(), "committed work is not in git status");

        gather_commits(&root, "committer-1").await.unwrap();
        let everything = pairs(&[(".gitignore", "added"), ("READ.md", "added"), ("README.md", "deleted"), ("kept.log", "added"), ("src/main.cpp", "modified")]);
        assert_eq!(summary(&worktree).await, everything);
        assert_eq!(current_branch(&worktree).await.as_deref(), Some("agentic/committer-1"));
        assert_eq!(run_checked("git", &["rev-parse", "HEAD"], &worktree).await.unwrap(), accepted);
        gather_commits(&root, "committer-1").await.unwrap(); // nothing left to gather
        assert_eq!(summary(&worktree).await, everything);

        // The scope applies to it.
        let mut undone = undo_outside_scope(&worktree, &["src".to_string()]).await.unwrap();
        undone.sort();
        assert_eq!(undone, vec![".gitignore", "READ.md", "README.md", "kept.log"]);
        assert_eq!(summary(&worktree).await, pairs(&[("src/main.cpp", "modified")]));

        // Accepted work is not shown again; the next commit is.
        commit_worktree(&worktree).await.unwrap();
        remember_starting_point(&root, "committer-1").await.unwrap();
        gather_commits(&root, "committer-1").await.unwrap();
        assert!(changed_files(&worktree).await.unwrap().is_empty());
        tokio::fs::write(worktree.join("src/next.hpp"), "#pragma once\n").await.unwrap();
        commit_all(&worktree, "third").await;
        gather_commits(&root, "committer-1").await.unwrap();
        assert_eq!(summary(&worktree).await, pairs(&[("src/next.hpp", "added")]));

        // A broken worktree must not make git work on the project's own branch.
        let project = run_checked("git", &["rev-parse", "HEAD"], &root).await.unwrap();
        tokio::fs::rename(worktree.join(".git"), worktree.join("git-moved")).await.unwrap();
        assert!(gather_commits(&root, "committer-1").await.is_err());
        assert_eq!(run_checked("git", &["rev-parse", "HEAD"], &root).await.unwrap(), project);
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn commits_the_project_already_has_are_not_the_agents() {
        let root = temporary_repository("rebased").await;
        let worktree = create_worktree(&root, "rebaser-1").await.unwrap();
        tokio::fs::write(worktree.join("src/agent.hpp"), "#pragma once\n").await.unwrap();
        commit_all(&worktree, "agent").await;
        tokio::fs::write(root.join("README.md"), "newer\n").await.unwrap();
        run_checked("git", &["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-am", "newer"], &root).await.unwrap();
        let newer = run_checked("git", &["rev-parse", "HEAD"], &root).await.unwrap();
        run_checked("git", &["-c", "user.name=agent", "-c", "user.email=agent@example.com", "rebase", "-q", newer.trim()], &worktree).await.unwrap();

        gather_commits(&root, "rebaser-1").await.unwrap();
        assert_eq!(summary(&worktree).await, pairs(&[("src/agent.hpp", "added")]));
        assert_eq!(run_checked("git", &["rev-parse", "HEAD"], &worktree).await.unwrap(), newer);
        let _ = tokio::fs::remove_dir_all(&root).await;
    }
    #[test]
    fn the_set_up_gitignore_keeps_out_secrets_and_build_folders() {
        let text = set_up_gitignore(&["node_modules".into(), "target".into(), "/build/".into(), "target".into(), "../etc".into(), "a\nb".into()]);
        assert!(text.starts_with("# Dependencies and build output\nbuild/\nnode_modules/\ntarget/\n\n"), "{text}");
        assert!(text.contains(".env\n") && text.contains("!.env.example") && text.contains("*.pem"));
        assert!(!text.contains("etc") && !text.contains("a\nb"), "unsafe names are left out: {text}");
        assert!(!set_up_gitignore(&[]).contains("Dependencies"));
    }

    #[tokio::test]
    async fn a_folder_without_git_is_set_up_for_agents() {
        let identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
        let root = std::env::temp_dir().join(format!("agentic_ide_git_setup_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(root.join("src")).await.unwrap();
        tokio::fs::create_dir_all(root.join("node_modules/left")).await.unwrap();
        tokio::fs::write(root.join("src/main.cpp"), "int main()\n{\n    return 0;\n}\n").await.unwrap();
        tokio::fs::write(root.join("node_modules/left/index.js"), "x\n").await.unwrap();
        tokio::fs::write(root.join(".env"), "TOKEN=secret\n").await.unwrap();
        assert_eq!(repository_state(&root).await, RepositoryState::None);

        let files = set_up_with(&root, &["node_modules".into()], &identity).await.unwrap();
        assert_eq!(repository_state(&root).await, RepositoryState::Ready);
        let committed = run_checked("git", &["ls-files"], &root).await.unwrap();
        assert_eq!(committed.lines().collect::<Vec<_>>(), vec![".gitignore", "src/main.cpp"], "dependencies and .env stay out");
        assert_eq!(files, 2);
        assert!(set_up_with(&root, &[], &identity).await.unwrap_err().contains("already"));

        // An agent can start from it now.
        create_worktree(&root, "first-1").await.unwrap();
        let _ = remove_worktree(&root, "first-1").await;
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn a_repository_without_commits_gets_its_first_and_keeps_its_gitignore() {
        let identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
        let root = std::env::temp_dir().join(format!("agentic_ide_git_empty_{}", std::process::id()));
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::create_dir_all(&root).await.unwrap();
        run_checked("git", &["init", "-q"], &root).await.unwrap();
        tokio::fs::write(root.join(".gitignore"), "mine/\n").await.unwrap();
        tokio::fs::write(root.join("notes.txt"), "hello\n").await.unwrap();
        assert_eq!(repository_state(&root).await, RepositoryState::Empty);
        assert_eq!(set_up_with(&root, &["target".into()], &identity).await.unwrap(), 2);
        assert_eq!(tokio::fs::read_to_string(root.join(".gitignore")).await.unwrap(), "mine/\n", "the user's .gitignore is kept");
        assert_eq!(repository_state(&root).await, RepositoryState::Ready);
        let _ = tokio::fs::remove_dir_all(&root).await;
    }

}
