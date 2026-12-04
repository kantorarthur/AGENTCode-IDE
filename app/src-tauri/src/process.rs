//! Small helpers for running tools (git, cmake, ctest) and capturing their output.

use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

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
