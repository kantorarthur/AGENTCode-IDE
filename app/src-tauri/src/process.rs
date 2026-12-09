//! Small helpers for running tools (git, cmake, ctest) and capturing their output.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::Stdio;
use std::sync::Mutex;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};

pub struct Output {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    /// stderr first: compilers write diagnostics there.
    pub fn combined(&self) -> String {
        let mut text = String::with_capacity(self.stdout.len() + self.stderr.len() + 1);
        text.push_str(&self.stderr);
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&self.stdout);
        text
    }
}

pub fn command(program: &str, directory: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

pub async fn run(program: &str, args: &[&str], directory: &Path) -> Result<Output, String> {
    let output = command(program, directory)
        .args(args)
        .output()
        .await
        .map_err(|error| format!("Cannot run {program}: {error}"))?;
    Ok(Output {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// Runs a command and returns stdout, or an error that includes stderr.
pub async fn run_checked(program: &str, args: &[&str], directory: &Path) -> Result<String, String> {
    let output = run(program, args, directory).await?;
    if output.success {
        Ok(output.stdout)
    } else {
        Err(format!("{program} {} failed: {}", args.join(" "), output.stderr.trim()))
    }
}

/// The programs the app runs for the user (agents, builds, tests, the Run button), so none of them
/// outlives it. Killing a program is not enough: tests start by ctest, node behind claude.cmd and
/// the like would go on, so each is stopped with everything it started.
#[derive(Default)]
struct Trees {
    live: Mutex<(BTreeSet<u32>, bool)>,
}

static TREES: Trees = Trees { live: Mutex::new((BTreeSet::new(), false)) };

impl Trees {
    fn add(&self, pid: u32) {
        let closing = self.live.lock().map(|mut live| {
            live.0.insert(pid);
            live.1
        });
        if closing.unwrap_or(false) {
            kill_tree(pid); // Started while the app closes.
        }
    }

    fn remove(&self, pid: u32) {
        if let Ok(mut live) = self.live.lock() {
            live.0.remove(&pid);
        }
    }

    fn close(&self) {
        let pids = self.live.lock().map(|mut live| {
            live.1 = true;
            std::mem::take(&mut live.0)
        });
        for pid in pids.unwrap_or_default() {
            kill_tree(pid);
        }
    }
}

/// When the app closes.
pub fn kill_all_trees() {
    TREES.close();
}

/// Stops a process and everything it started (cmake -> compiler, cargo run -> program). On Unix the
/// process must lead its own group: see `own_tree`.
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = std::process::Command::new("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null());
        command.creation_flags(0x0800_0000);
        let _ = command.status();
    }
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stderr(Stdio::null()).status();
    }
}

/// Makes the program the head of its own tree, which `Tree` can then stop as a whole.
pub fn own_tree(command: &mut Command) {
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(not(unix))]
    let _ = command;
}

/// A running program with everything it starts. Dropped before `finished` (a timeout, a cancel, an
/// error), it stops all of it. Keep it in a variable after the `Child`, so that it goes first: on
/// Windows the tree can only be followed while its head is there.
pub struct Tree {
    pid: Option<u32>,
    trees: &'static Trees,
}

impl Tree {
    pub fn of(child: &Child) -> Self {
        Self::within(child, &TREES)
    }

    fn within(child: &Child, trees: &'static Trees) -> Self {
        let pid = child.id();
        if let Some(pid) = pid {
            trees.add(pid);
        }
        Self { pid, trees }
    }

    /// The program ended by itself: what it left running on purpose stays.
    pub fn finished(mut self) {
        if let Some(pid) = self.pid.take() {
            self.trees.remove(pid);
        }
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        if let Some(pid) = self.pid.take() {
            self.trees.remove(pid);
            kill_tree(pid);
        }
    }
}

async fn read_all(pipe: Option<impl AsyncRead + Unpin>) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    if let Some(mut pipe) = pipe {
        pipe.read_to_end(&mut bytes).await?;
    }
    Ok(bytes)
}

/// `Command::output`, except that a future dropped halfway stops everything the program started.
pub async fn output_of_tree(mut command: Command) -> std::io::Result<std::process::Output> {
    own_tree(&mut command);
    let mut child = command.spawn()?;
    let tree = Tree::of(&child);
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let (stdout, stderr, status) = tokio::try_join!(read_all(stdout), read_all(stderr), child.wait())?;
    tree.finished();
    Ok(std::process::Output { status, stdout, stderr })
}

#[cfg(all(test, unix))]
pub(crate) mod tests {
    use super::*;
    use std::time::Duration;

    pub(crate) fn is_running(pid: &str) -> bool {
        // A killed process waits as a zombie until it is reaped: its state is Z.
        std::process::Command::new("ps").args(["-o", "stat=", "-p", pid.trim()]).output().is_ok_and(|output| {
            let state = String::from_utf8_lossy(&output.stdout).trim().to_string();
            !state.is_empty() && !state.starts_with('Z')
        })
    }

    pub(crate) async fn wait_for_pid(file: &Path) -> String {
        for _ in 0..200 {
            if let Some(pid) = std::fs::read_to_string(file).ok().filter(|text| text.ends_with('\n')) {
                return pid.trim().to_string();
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("{} was not written", file.display());
    }

    fn script(file: &Path) -> Command {
        let mut command = command("sh", &std::env::temp_dir());
        command.args(["-c", "sleep 61 & echo $! > \"$0\"; wait"]).arg(file);
        own_tree(&mut command);
        command
    }

    #[tokio::test]
    async fn closing_the_app_stops_what_its_programs_started() {
        let trees: &'static Trees = Box::leak(Box::default());
        let file = std::env::temp_dir().join(format!("agentic_tree_{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let child = script(&file).spawn().unwrap();
        let tree = Tree::within(&child, trees);
        let grandchild = wait_for_pid(&file).await;
        assert!(is_running(&grandchild));
        trees.close();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!is_running(&grandchild));
        tree.finished();

        // One that starts while the app closes does not stay either.
        let mut late = script(&file).spawn().unwrap();
        let _late = Tree::within(&late, trees);
        assert!(tokio::time::timeout(Duration::from_secs(5), late.wait()).await.is_ok());
        let _ = std::fs::remove_file(&file);
    }

    #[tokio::test]
    async fn output_is_collected_and_a_finished_program_is_left_alone() {
        let mut command = command("sh", &std::env::temp_dir());
        command.args(["-c", "echo out; echo err >&2; exit 3"]);
        let output = output_of_tree(command).await.unwrap();
        assert_eq!((output.stdout.as_slice(), output.stderr.as_slice(), output.status.code()), (b"out\n".as_slice(), b"err\n".as_slice(), Some(3)));
    }
}
