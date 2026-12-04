//! Which tools the detected languages need, whether they are installed, and how to install them.
//! Used by the Settings "Toolchain" section and by verification when a tool is missing.

use crate::core_bridge::CoreBridge;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub tool: String,
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub hint: String,
    /// Steps that use the tool, like "Rust · Build".
    pub needed_by: Vec<String>,
    /// True when every step that uses it is optional: verification works without it.
    pub optional: bool,
}

/// How to install a tool, for the current platform. Short enough for one line in the UI.
pub fn install_hint(tool: &str) -> String {
    let windows = cfg!(windows);
    let mac = cfg!(target_os = "macos");
    let pick = |windows_hint: &str, mac_hint: &str, linux_hint: &str| -> String {
        if windows {
            windows_hint.to_string()
        } else if mac {
            mac_hint.to_string()
        } else {
            linux_hint.to_string()
        }
    };
    match tool {
        "cmake" | "ctest" => pick("winget install Kitware.CMake", "brew install cmake", "sudo apt install cmake (or your distribution's package)"),
        "clang-tidy" | "clang-format" => pick("winget install LLVM.LLVM", "brew install llvm", "sudo apt install clang-tidy"),
        "cargo" | "rustc" | "rustfmt" => "Install Rust with rustup: https://rustup.rs".to_string(),
        "cargo-clippy" => "rustup component add clippy".to_string(),
        "python" | "python3" => pick("winget install Python.Python.3.12", "brew install python", "sudo apt install python3"),
        "pytest" => "pip install pytest (inside the project's virtual environment)".to_string(),
        "ruff" => "pip install ruff".to_string(),
        "mypy" => "pip install mypy".to_string(),
        "node" | "npm" | "npx" => pick("winget install OpenJS.NodeJS.LTS", "brew install node", "Install Node.js LTS: https://nodejs.org"),
        "pnpm" => "npm install -g pnpm".to_string(),
        "yarn" => "npm install -g yarn".to_string(),
        "go" | "gofmt" => pick("winget install GoLang.Go", "brew install go", "Install Go: https://go.dev/dl"),
        "mvn" => pick("winget install Apache.Maven (needs a JDK)", "brew install maven", "sudo apt install maven"),
        "gradle" => "Use the project's Gradle wrapper (gradlew) or install Gradle: https://gradle.org/install".to_string(),
        "java" | "javac" => pick("winget install EclipseAdoptium.Temurin.21.JDK", "brew install --cask temurin", "sudo apt install openjdk-21-jdk"),
        _ => format!("Install {tool} and make sure it is on PATH"),
    }
}

/// Arguments that print a version. Most tools take --version; a few do not.
fn version_arguments(tool: &str) -> &'static [&'static str] {
    match tool {
        "go" => &["version"],
        "mvn" => &["-v"],
        _ => &["--version"],
    }
}

async fn tool_version(path: &Path, tool: &str) -> Option<String> {
    let mut command = crate::process::command(&path.to_string_lossy(), &std::env::temp_dir());
    command.args(version_arguments(tool));
    let output = tokio::time::timeout(VERSION_TIMEOUT, command.output()).await.ok()?.ok()?;
    let text = if output.stdout.is_empty() { output.stderr } else { output.stdout };
    let text = String::from_utf8_lossy(&text);
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(80).collect())
}

pub fn find_tool(tool: &str) -> Option<PathBuf> {
    which::which(tool).ok()
}

/// Every tool named by the detected steps, with where it is and its version.
pub async fn status(core: &CoreBridge, root: &Path, profiles_directory: &Path) -> Result<Vec<ToolStatus>, String> {
    let detection = core
        .call(
            "project.detect",
            json!({ "root": root, "config_root": root, "profiles_dir": profiles_directory }),
        )
        .await?;

    // tool -> (step labels, every use optional)
    let mut tools: BTreeMap<String, (Vec<String>, bool)> = BTreeMap::new();
    let languages = detection["languages"].as_array().cloned().unwrap_or_default();
    for language in &languages {
        let name = language["name"].as_str().unwrap_or("");
        for step in language["steps"].as_array().into_iter().flatten() {
            let label = format!("{name} · {}", step["name"].as_str().unwrap_or(""));
            let optional = step["optional"].as_bool().unwrap_or(false);
            for tool in step["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let entry = tools.entry(tool.to_string()).or_insert_with(|| (Vec::new(), true));
                entry.0.push(label.clone());
                entry.1 &= optional;
            }
        }
    }

    let checks = tools.into_iter().map(|(tool, (needed_by, optional))| async move {
        let path = find_tool(&tool);
        let version = match &path {
            Some(path) => tool_version(path, &tool).await,
            None => None,
        };
        ToolStatus {
            hint: install_hint(&tool),
            found: path.is_some(),
            path: path.map(|path| path.to_string_lossy().into_owned()),
            version,
            tool,
            needed_by,
            optional,
        }
    });
    Ok(futures_util::future::join_all(checks).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_builtin_tool_has_a_specific_hint() {
        for tool in ["cmake", "ctest", "clang-tidy", "cargo", "cargo-clippy", "pytest", "ruff", "mypy", "npm", "npx", "go", "mvn"] {
            assert!(!install_hint(tool).starts_with("Install ") || install_hint(tool).contains("http"), "{tool}: {}", install_hint(tool));
        }
        assert_eq!(install_hint("zig"), "Install zig and make sure it is on PATH");
    }

    #[test]
    fn go_prints_its_version_with_a_subcommand() {
        assert_eq!(version_arguments("go"), &["version"]);
        assert_eq!(version_arguments("cargo"), &["--version"]);
    }
}
