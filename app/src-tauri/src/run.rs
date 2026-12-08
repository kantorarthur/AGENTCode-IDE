//! The Build and Run buttons. Commands come from the "run" section of the language profiles:
//! one rule for the file open in the editor and one for the whole project. This module fills in
//! the placeholders, runs the commands with their output streamed to the Output panel, sends the
//! user's input to the program, and stops the whole process tree on request.
//!
//! Runs always use the user's project folder (never an agent's worktree) and build into
//! .agentic_ide/builds/run, apart from the verification builds.

use crate::core_bridge::CoreBridge;
use crate::trust::{self, TrustStore};
use crate::{git, process, toolchain, verify};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, watch, Mutex};

/// Output past this size is dropped (the program keeps running), so a runaway loop cannot freeze the UI.
const MAX_FORWARDED_BYTES: usize = 8 << 20;
const CONFIGURED_MARKER: &str = ".agentic_configured";

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    pub project_root: String,
    /// "file": the file in the editor; "project": the project of one detected language.
    pub mode: String,
    /// Project-relative path of the file, for mode "file".
    pub file: Option<String>,
    /// Profile id and folder of the language, for mode "project".
    pub profile: Option<String>,
    #[serde(default)]
    pub directory: String,
    /// CMake target to build and run, when the project lists targets.
    pub target: Option<String>,
    /// Build only, without starting the program.
    #[serde(default)]
    pub build_only: bool,
    /// Build, then start the program in the debugger (the rule's "debug" section).
    #[serde(default)]
    pub debug: bool,
}

/// What a Debug run needs besides the build: the debugger, and the breakpoints to set before
/// the program starts (project-relative path -> DAP source breakpoints).
pub struct DebugLaunch {
    pub manager: Arc<crate::debug::DebugManager>,
    pub breakpoints: HashMap<String, Vec<Value>>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Target {
    pub name: String,
    pub path: String,
}

/// Where run events go: Tauri events in the app, a recorder in tests.
pub trait RunEvents: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: Value);
}

impl RunEvents for tauri::AppHandle {
    fn emit(&self, event: &str, payload: Value) {
        let _ = tauri::Emitter::emit(self, event, payload);
    }
}

enum Input {
    Line(String),
    Close,
}

/// The run in progress. After it ends, its channels are closed, so input and stop report false.
struct ActiveRun {
    input: mpsc::UnboundedSender<Input>,
    stop: watch::Sender<bool>,
}

#[derive(Default)]
pub struct RunManager {
    active: Mutex<Option<ActiveRun>>,
    next_id: AtomicU64,
}

/// Everything one run needs; cloned into the task that performs it.
pub struct RunContext {
    pub core: Arc<CoreBridge>,
    pub profiles_directory: PathBuf,
}

/// Values for the placeholders of one rule.
#[derive(Default, Clone, Debug)]
struct Placeholders {
    root: PathBuf,
    build_dir: PathBuf,
    scaffold_dir: PathBuf,
    file: PathBuf,
    file_stem: String,
    file_dir: PathBuf,
    target: String,
    executable: PathBuf,
    main_class: String,
    classpath: String,
    /// Rust projects being debugged: the binary cargo builds.
    cargo_bin: String,
}

impl Placeholders {
    fn apply(&self, argument: &str) -> String {
        let text = |path: &Path| path.to_string_lossy().into_owned();
        argument
            .replace("{root}", &text(&self.root))
            .replace("{build_dir}", &text(&self.build_dir))
            .replace("{scaffold_dir}", &text(&self.scaffold_dir))
            .replace("{file_dir}", &text(&self.file_dir))
            .replace("{file_stem}", &self.file_stem)
            .replace("{file}", &text(&self.file))
            .replace("{target}", &self.target)
            .replace("{executable}", &text(&self.executable))
            .replace("{main_class}", &self.main_class)
            .replace("{classpath}", &self.classpath)
            .replace("{cargo_bin}", &self.cargo_bin)
    }

    fn command(&self, arguments: &[String]) -> Vec<String> {
        arguments.iter().map(|argument| self.apply(argument)).collect()
    }
}

fn strings(value: &Value) -> Vec<String> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

fn commands(value: &Value) -> Vec<Vec<String>> {
    value.as_array().into_iter().flatten().map(strings).filter(|command| !command.is_empty()).collect()
}

/// A program name that is a valid CMake target and file name: letters, digits and '_'.
fn program_name(stem: &str) -> String {
    let mut name: String = stem.chars().map(|character| if character.is_ascii_alphanumeric() { character } else { '_' }).collect();
    if name.is_empty() || name.starts_with(|character: char| character.is_ascii_digit()) {
        name.insert_str(0, "p_");
    }
    name
}

fn short_hash(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

const C_FAMILY_SOURCES: [&str; 5] = ["c", "cc", "cpp", "cxx", "c++"];
const MAXIMUM_SCAFFOLD_SOURCES: usize = 500;
/// Folders that never hold sources of the program being run.
const SKIPPED_FOLDERS: [&str; 8] = ["build", "out", "bin", "target", "node_modules", "dist", "cmake-build-debug", "cmake-build-release"];

fn is_identifier_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

/// Whether C or C++ source defines its own main(): "int main(", "int main (void)", "auto main() -> int".
/// A heuristic that skips comments and strings well enough to tell programs from libraries.
fn defines_main(source: &str) -> bool {
    let mut in_block_comment = false;
    for raw_line in source.lines() {
        let mut line = raw_line.to_string();
        if in_block_comment {
            match line.find("*/") {
                Some(end) => {
                    line.replace_range(..end + 2, "");
                    in_block_comment = false;
                }
                None => continue,
            }
        }
        while let Some(start) = line.find("/*") {
            match line[start..].find("*/") {
                Some(end) => line.replace_range(start..start + end + 2, " "),
                None => {
                    line.truncate(start);
                    in_block_comment = true;
                }
            }
        }
        if let Some(comment) = line.find("//") {
            line.truncate(comment);
        }
        let mut search = 0;
        while let Some(found) = line[search..].find("main") {
            let start = search + found;
            let end = start + 4;
            search = end;
            let before = line[..start].trim_end();
            let after = line[end..].trim_start();
            let whole_word = !line[..start].ends_with(is_identifier_character) && !line[end..].starts_with(is_identifier_character);
            // A return type (or "*" / "&") right before it: a definition or declaration, not a call.
            let has_type = before.ends_with(is_identifier_character) && !before.ends_with("return");
            if whole_word && after.starts_with('(') && has_type {
                return true;
            }
        }
    }
    false
}

/// The open C/C++ file plus the other sources of its folder that have no main() of their own:
/// a program split into main.c and list.c builds, and a folder of exercises (one main each) runs
/// only the one that is open.
fn c_family_sources(file: &Path) -> Vec<PathBuf> {
    let mut sources = vec![file.to_path_buf()];
    let Some(folder) = file.parent() else { return sources };
    let Ok(entries) = std::fs::read_dir(folder) else { return sources };
    let mut others: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path != file && path.is_file())
        .filter(|path| {
            path.extension()
                .map(|extension| extension.to_string_lossy().to_lowercase())
                .is_some_and(|extension| C_FAMILY_SOURCES.contains(&extension.as_str()))
        })
        .filter(|path| std::fs::read(path).map(|bytes| !defines_main(&String::from_utf8_lossy(&bytes))).unwrap_or(false))
        .collect();
    others.sort();
    others.truncate(MAXIMUM_SCAFFOLD_SOURCES);
    sources.extend(others);
    sources
}

fn cmake_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// The small CMake project that builds the open file (and its companions) with whatever compiler
/// CMake finds. Headers are found next to the file, in its include/ folder and in the project's.
fn scaffold_cmake(sources: &[PathBuf], name: &str, include_directories: &[PathBuf]) -> String {
    let sources: Vec<String> = sources.iter().map(|source| format!("\"{}\"", cmake_path(source))).collect();
    let includes: Vec<String> = include_directories.iter().map(|folder| format!("\"{}\"", cmake_path(folder))).collect();
    format!(
        "# Written by AGENTCode to build the open file. Changes are overwritten.\n\
         cmake_minimum_required(VERSION 3.20)\n\
         project({name} LANGUAGES C CXX)\n\
         set(CMAKE_CXX_STANDARD 23)\n\
         set(CMAKE_C_STANDARD 17)\n\
         add_executable({name}\n    {}\n)\n\
         target_include_directories({name} PRIVATE\n    {}\n)\n\
         if(MSVC)\n    target_compile_options({name} PRIVATE /W4 /EHsc /utf-8)\n\
         else()\n    target_compile_options({name} PRIVATE -Wall -Wextra)\nendif()\n",
        sources.join("\n    "),
        includes.join("\n    ")
    )
}

fn include_directories(file: &Path, project_root: &Path) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(folder) = file.parent() {
        folders.push(folder.to_path_buf());
        folders.push(folder.join("include"));
    }
    folders.push(project_root.join("include"));
    let mut unique = Vec::new();
    for folder in folders {
        if folder.is_dir() && !unique.contains(&folder) {
            unique.push(folder);
        }
    }
    unique
}

/// Java without Maven or Gradle: the source root is the file's folder minus its package folders
/// (src/shop/ui/Main.java in package shop.ui -> src). Every .java file below it is compiled.
fn java_source_root(file: &Path, main_class: &str) -> PathBuf {
    let folder = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let package: Vec<&str> = main_class.split('.').collect();
    let package = &package[..package.len().saturating_sub(1)];
    let mut root = folder.clone();
    for part in package.iter().rev() {
        if root.file_name().is_some_and(|name| name == *part) {
            root.pop();
        } else {
            return folder; // the folders do not match the package: compile just this folder
        }
    }
    root
}

fn java_sources(root: &Path, sources: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    let mut entries: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
    entries.sort();
    for path in entries {
        if sources.len() >= 5000 {
            return;
        }
        let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        if path.is_dir() {
            if !name.starts_with('.') && !SKIPPED_FOLDERS.contains(&name.as_str()) {
                java_sources(&path, sources);
            }
        } else if name.ends_with(".java") {
            sources.push(path);
        }
    }
}

/// The .jar files in lib/ or libs/ next to the source root, one folder up (src/../lib) or in the project.
fn java_libraries(source_root: &Path, project_root: &Path) -> Vec<PathBuf> {
    let mut folders = vec![source_root.to_path_buf()];
    if let Some(parent) = source_root.parent() {
        if parent.starts_with(project_root) {
            folders.push(parent.to_path_buf());
        }
    }
    folders.push(project_root.to_path_buf());
    let mut jars = Vec::new();
    for folder in folders {
        for name in ["lib", "libs"] {
            let Ok(entries) = std::fs::read_dir(folder.join(name)) else { continue };
            let mut found: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("jar")))
                .collect();
            found.sort();
            for jar in found {
                if !jars.contains(&jar) {
                    jars.push(jar);
                }
            }
        }
    }
    jars
}

/// Writes {build_dir}/sources.txt for javac and returns the classpath: the classes folder and the jars.
fn prepare_javac(values: &Placeholders, project_root: &Path) -> Result<(String, String), String> {
    let source_root = java_source_root(&values.file, &values.main_class);
    let mut sources = Vec::new();
    java_sources(&source_root, &mut sources);
    if !sources.contains(&values.file) {
        sources.push(values.file.clone());
    }
    // javac argument files: one quoted path per line; '/' works on every platform.
    let list: String = sources.iter().map(|source| format!("\"{}\"\n", cmake_path(source))).collect();
    std::fs::write(values.build_dir.join("sources.txt"), list).map_err(|error| error.to_string())?;

    // Classes of deleted files must not linger from an earlier build.
    let classes = values.build_dir.join("classes");
    let _ = std::fs::remove_dir_all(&classes);
    std::fs::create_dir_all(&classes).map_err(|error| error.to_string())?;

    let jars = java_libraries(&source_root, project_root);
    let separator = if cfg!(windows) { ";" } else { ":" };
    let classpath: Vec<String> = std::iter::once(&classes).chain(jars.iter()).map(|path| path.to_string_lossy().into_owned()).collect();
    let relative = source_root.strip_prefix(project_root).map(|path| path.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let mut summary = format!("Compiling {} Java file{} from {}", sources.len(), if sources.len() == 1 { "" } else { "s" }, if relative.is_empty() { "the project folder" } else { relative.as_str() });
    if !jars.is_empty() {
        summary.push_str(&format!(", with {} librar{} from lib/", jars.len(), if jars.len() == 1 { "y" } else { "ies" }));
    }
    Ok((classpath.join(separator), summary))
}

/// Executable targets from the CMake File API reply in build_dir (written by the last configure).
pub fn cmake_targets(build_dir: &Path) -> Result<Vec<Target>, String> {
    let reply = build_dir.join(".cmake/api/v1/reply");
    let read_json = |path: &Path| -> Result<Value, String> {
        let text = std::fs::read_to_string(path).map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
        serde_json::from_str(&text).map_err(|error| format!("Invalid CMake reply {}: {error}", path.display()))
    };

    let mut indexes: Vec<PathBuf> = std::fs::read_dir(&reply)
        .map_err(|_| "CMake has not listed the targets yet: build once".to_string())?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("index-") && name.ends_with(".json")))
        .collect();
    indexes.sort();
    let index = read_json(indexes.last().ok_or("CMake wrote no reply index")?)?;
    let codemodel_file = index["objects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|object| object["kind"] == "codemodel")
        .and_then(|object| object["jsonFile"].as_str())
        .ok_or("The CMake reply has no codemodel")?;
    let codemodel = read_json(&reply.join(codemodel_file))?;

    let configurations = codemodel["configurations"].as_array().cloned().unwrap_or_default();
    let configuration = configurations
        .iter()
        .find(|configuration| configuration["name"] == "Debug")
        .or_else(|| configurations.first())
        .ok_or("The CMake codemodel has no configuration")?;

    let mut targets = Vec::new();
    for entry in configuration["targets"].as_array().into_iter().flatten() {
        let Some(file) = entry["jsonFile"].as_str() else { continue };
        let target = read_json(&reply.join(file))?;
        if target["type"] != "EXECUTABLE" {
            continue;
        }
        let Some(artifact) = target["artifacts"].as_array().and_then(|artifacts| artifacts.first()).and_then(|artifact| artifact["path"].as_str()) else {
            continue;
        };
        let path = if Path::new(artifact).is_absolute() { PathBuf::from(artifact) } else { build_dir.join(artifact) };
        targets.push(Target {
            name: target["name"].as_str().unwrap_or_default().to_string(),
            path: path.to_string_lossy().into_owned(),
        });
    }
    targets.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(targets)
}

fn request_file_api(build_dir: &Path) -> Result<(), String> {
    let query = build_dir.join(".cmake/api/v1/query");
    std::fs::create_dir_all(&query).map_err(|error| error.to_string())?;
    std::fs::write(query.join("codemodel-v2"), "").map_err(|error| error.to_string())
}

/// Lexical normalisation: "a/./b/../c" -> "a/c", without touching the disk.
fn normalise(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other),
        }
    }
    result
}

/// A diagnostic's file as a project-relative path the editor can open, or absolute when outside.
fn project_path(file: &str, working_directory: &Path, project_root: &Path) -> String {
    let path = Path::new(file);
    let absolute = normalise(&if path.is_absolute() { path.to_path_buf() } else { working_directory.join(path) });
    let root = normalise(&std::fs::canonicalize(project_root).unwrap_or_else(|_| project_root.to_path_buf()));
    let absolute_canonical = std::fs::canonicalize(&absolute).unwrap_or(absolute.clone());
    let relative = if cfg!(windows) {
        let lower = |path: &Path| path.to_string_lossy().replace('\\', "/").to_lowercase();
        let (full, prefix) = (lower(&absolute_canonical), format!("{}/", lower(&root).trim_end_matches('/')));
        full.starts_with(&prefix).then(|| absolute_canonical.to_string_lossy().replace('\\', "/")[prefix.len()..].to_string())
    } else {
        absolute_canonical.strip_prefix(&root).ok().map(|relative| relative.to_string_lossy().replace('\\', "/"))
    };
    relative.unwrap_or_else(|| absolute.to_string_lossy().into_owned())
}

/// Stops a process and everything it started (cmake -> compiler, cargo run -> program).
pub(crate) fn kill_tree(child: &mut tokio::process::Child) {
    let Some(pid) = child.id() else { return };
    #[cfg(windows)]
    {
        let mut command = std::process::Command::new("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null());
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
        let _ = command.status();
    }
    #[cfg(unix)]
    {
        // The child leads its own process group (process_group(0)), so -pid reaches all of it.
        let _ = std::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stderr(Stdio::null()).status();
    }
    let _ = child.start_kill();
}

/// One run, from detection to the program's exit. Lives in its own task.
struct Runner {
    id: u64,
    events: Arc<dyn RunEvents>,
    stop: watch::Receiver<bool>,
    forwarded: usize,
}

enum Finished {
    Exited(Option<i32>),
    Stopped,
}

impl Runner {
    fn emit(&self, event: &str, mut payload: Value) {
        payload["runId"] = json!(self.id);
        self.events.emit(event, payload);
    }

    fn output(&mut self, stream: &str, text: &str) {
        if self.forwarded >= MAX_FORWARDED_BYTES {
            return;
        }
        self.forwarded += text.len();
        let text = if self.forwarded >= MAX_FORWARDED_BYTES { format!("{text}\n[output truncated at 8 MB]\n") } else { text.to_string() };
        self.emit("run-output", json!({ "stream": stream, "text": text }));
    }

    /// Lets the Output panel offer an Install button.
    fn missing_tool(&self, tool: &str) {
        self.emit("run-missing-tool", json!({ "tool": tool, "hint": toolchain::install_hint(tool), "installable": toolchain::can_install(tool) }));
    }

    fn info(&mut self, text: &str) {
        self.output("info", &format!("{text}\n"));
    }

    /// Runs one command, streaming its output. Returns its exit and, if collect is set, all its output.
    async fn run_command(
        &mut self,
        arguments: &[String],
        directory: &Path,
        env: &HashMap<String, String>,
        stream: &str,
        collect: bool,
        mut input: Option<&mut mpsc::UnboundedReceiver<Input>>,
    ) -> Result<(Finished, String), String> {
        let program = arguments.first().ok_or("Empty command")?;
        let resolved = verify::resolve_program(program, directory).ok_or_else(|| format!("{program} was not found"))?;
        self.output("command", &format!("$ {}\n", arguments.join(" ")));

        let mut command = process::command(&resolved.to_string_lossy(), directory);
        command.args(&arguments[1..]).envs(env).stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn().map_err(|error| format!("Cannot start {program}: {error}"))?;

        let mut stdin = child.stdin.take();
        let (sender, mut chunks) = mpsc::unbounded_channel::<(bool, Vec<u8>)>();
        for (is_error, pipe) in [(false, child.stdout.take().map(|pipe| Box::new(pipe) as Box<dyn AsyncRead + Unpin + Send>)), (true, child.stderr.take().map(|pipe| Box::new(pipe) as Box<dyn AsyncRead + Unpin + Send>))] {
            let Some(mut pipe) = pipe else { continue };
            let sender = sender.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 8192];
                while let Ok(read) = pipe.read(&mut buffer).await {
                    if read == 0 || sender.send((is_error, buffer[..read].to_vec())).is_err() {
                        break;
                    }
                }
            });
        }
        drop(sender);

        // Bytes of a UTF-8 character split across two reads wait for the rest.
        let mut pending: [Vec<u8>; 2] = [Vec::new(), Vec::new()];
        let mut collected = String::new();
        let mut stop = self.stop.clone();
        let mut pipes_open = true;
        // A grandchild can keep the pipes open after the program exits; output is drained briefly, then the run ends.
        let mut exited: Option<Option<i32>> = None;
        let drain_deadline = tokio::time::sleep(std::time::Duration::from_secs(3600));
        tokio::pin!(drain_deadline);
        let finished = loop {
            if let (Some(code), false) = (exited, pipes_open) {
                break Finished::Exited(code);
            }
            tokio::select! {
                chunk = chunks.recv(), if pipes_open => match chunk {
                    Some((is_error, bytes)) => {
                        let slot = &mut pending[usize::from(is_error)];
                        slot.extend_from_slice(&bytes);
                        let valid = match std::str::from_utf8(slot) {
                            Ok(_) => slot.len(),
                            Err(error) if error.error_len().is_none() => error.valid_up_to(),
                            Err(_) => slot.len(),
                        };
                        let text = String::from_utf8_lossy(&slot[..valid]).into_owned();
                        slot.drain(..valid);
                        if collect {
                            collected.push_str(&text);
                        }
                        let name = if is_error { "stderr" } else { stream };
                        self.output(name, &text);
                    }
                    None => pipes_open = false,
                },
                line = async {
                    match input.as_mut() {
                        Some(receiver) => receiver.recv().await,
                        None => std::future::pending().await,
                    }
                }, if stdin.is_some() => match line {
                    Some(Input::Line(text)) => {
                        if let Some(pipe) = stdin.as_mut() {
                            if pipe.write_all(text.as_bytes()).await.is_err() || pipe.flush().await.is_err() {
                                stdin = None;
                            }
                        }
                    }
                    Some(Input::Close) | None => stdin = None,
                },
                status = child.wait(), if exited.is_none() => {
                    exited = Some(status.ok().and_then(|status| status.code()));
                    stdin = None;
                    drain_deadline.as_mut().reset(tokio::time::Instant::now() + std::time::Duration::from_millis(300));
                }
                _ = &mut drain_deadline, if exited.is_some() && pipes_open => {
                    break Finished::Exited(exited.flatten());
                }
                () = async { let _ = stop.wait_for(|stopped| *stopped).await; } => {
                    kill_tree(&mut child);
                    let _ = child.wait().await;
                    break Finished::Stopped;
                }
            }
        };
        for (index, rest) in pending.iter().enumerate() {
            if !rest.is_empty() {
                let text = String::from_utf8_lossy(rest).into_owned();
                self.output(if index == 1 { "stderr" } else { stream }, &text);
            }
        }
        Ok((finished, collected))
    }

    async fn diagnostics(&self, core: &CoreBridge, format: &str, log: &str, working_directory: &Path, project_root: &Path) -> usize {
        if format == "exit-code" || log.is_empty() {
            return 0;
        }
        let Ok(report) = core.call("report.parse", json!({ "format": format, "text": log })).await else { return 0 };
        let mut seen = std::collections::HashSet::new();
        let mut list = Vec::new();
        for diagnostic in report["diagnostics"].as_array().into_iter().flatten() {
            let file = diagnostic["file"].as_str().unwrap_or_default();
            if file.is_empty() {
                continue;
            }
            // MSBuild appends the project file: "... [C:\build\x.vcxproj]".
            let mut message = diagnostic["message"].as_str().unwrap_or_default().to_string();
            if message.ends_with("proj]") {
                if let Some(start) = message.rfind(" [") {
                    message.truncate(start);
                }
            }
            let entry = json!({
                "file": project_path(file, working_directory, project_root),
                "line": diagnostic["line"],
                "column": diagnostic["column"],
                "level": diagnostic["level"],
                "message": message,
            });
            if seen.insert(entry.to_string()) {
                list.push(entry);
            }
        }
        let count = list.len();
        if count > 0 {
            self.emit("run-diagnostics", json!({ "diagnostics": list }));
        }
        count
    }
}

impl RunManager {
    /// Starts a run; the previous one, if any, is stopped first. Progress arrives as events.
    pub async fn start(&self, context: RunContext, trust_store: Arc<TrustStore>, events: Arc<dyn RunEvents>, request: RunRequest, debug: Option<DebugLaunch>) -> Result<u64, String> {
        self.stop().await;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (input_sender, input_receiver) = mpsc::unbounded_channel();
        let (stop_sender, stop_receiver) = watch::channel(false);
        *self.active.lock().await = Some(ActiveRun { input: input_sender, stop: stop_sender });

        let runner = Runner { id, events, stop: stop_receiver, forwarded: 0 };
        tokio::spawn(perform(runner, context, trust_store, request, input_receiver, debug));
        Ok(id)
    }

    pub async fn send_input(&self, text: String) -> bool {
        self.active.lock().await.as_ref().is_some_and(|run| run.input.send(Input::Line(text)).is_ok())
    }

    pub async fn close_input(&self) -> bool {
        self.active.lock().await.as_ref().is_some_and(|run| run.input.send(Input::Close).is_ok())
    }

    pub async fn stop(&self) -> bool {
        match self.active.lock().await.take() {
            Some(run) => run.stop.send(true).is_ok(),
            None => false,
        }
    }
}

/// The rule, folders and placeholders for a request.
struct Plan {
    rule: Value,
    values: Placeholders,
    working_directory: PathBuf,
    title: String,
    cmake_targets: bool,
}

/// Java: the file's package declaration plus its name, such as "shop.ui.Main".
fn java_main_class(file: &Path) -> String {
    let stem = file.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let source = std::fs::read_to_string(file).unwrap_or_default();
    let package = source
        .lines()
        .map(str::trim)
        .find_map(|line| line.strip_prefix("package ").and_then(|rest| rest.split(';').next()).map(str::trim))
        .filter(|name| !name.is_empty() && name.chars().all(|character| character.is_alphanumeric() || character == '.' || character == '_'));
    match package {
        Some(package) => format!("{package}.{stem}"),
        None => stem,
    }
}

/// The nearest folder from the file's folder up to the project root that has one of the markers.
fn project_folder_of(file: &Path, root: &Path, markers: &[String]) -> Option<PathBuf> {
    let mut folder = file.parent()?.to_path_buf();
    loop {
        if markers.iter().any(|marker| folder.join(marker).is_file()) {
            return Some(folder);
        }
        if folder == root || !folder.starts_with(root) || !folder.pop() {
            return None;
        }
    }
}

fn file_build_folder(root: &Path, relative: &str) -> PathBuf {
    let stem = Path::new(relative).file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    git::data_directory(root).join("builds").join("run").join(format!("file-{}-{}", program_name(&stem), short_hash(relative)))
}

fn plan(request: &RunRequest, detection: &Value) -> Result<Plan, String> {
    let root = PathBuf::from(&request.project_root);
    match request.mode.as_str() {
        "file" => {
            let relative = request.file.as_deref().ok_or("Open a file to run it")?;
            let file = root.join(relative);
            let name = file.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
            // The first rule for this extension whose project markers (if any) are found:
            // a Java file inside a Maven project runs through Maven, with its dependencies.
            let mut project_folder = None;
            let rule = detection["run_files"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|rule| strings(&rule["extensions"]).iter().any(|extension| name.ends_with(&extension.to_lowercase())))
                .find(|rule| {
                    let markers = strings(&rule["project_markers"]);
                    if markers.is_empty() {
                        return true;
                    }
                    project_folder = project_folder_of(&file, &root, &markers);
                    project_folder.is_some()
                })
                .cloned()
                .ok_or_else(|| format!("No language profile can run {name}"))?;
            let stem = file.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
            let base = file_build_folder(&root, relative);
            let scaffold = rule["scaffold"] == "cmake";
            let file_dir = file.parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone());
            let working_directory = project_folder.clone().unwrap_or_else(|| file_dir.clone());
            let values = Placeholders {
                root: working_directory.clone(),
                main_class: java_main_class(&file),
                build_dir: if scaffold { base.join("build") } else { base.clone() },
                scaffold_dir: base.join("source"),
                file: file.clone(),
                file_stem: program_name(&stem),
                file_dir: file_dir.clone(),
                ..Placeholders::default()
            };
            let title = format!("{} · {relative}", rule["name"].as_str().unwrap_or(""));
            Ok(Plan { rule, values, working_directory, title, cmake_targets: false })
        }
        "project" => {
            let profile = request.profile.as_deref().ok_or("Choose which project to run")?;
            let language = detection["languages"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|language| language["id"] == profile && language["directory"].as_str().unwrap_or("") == request.directory)
                .ok_or("That language is no longer detected in this project")?;
            let rule = language["run"].clone();
            if !rule.is_object() {
                return Err(format!("The {} profile has no run command for this project", language["name"].as_str().unwrap_or(profile)));
            }
            let directory = if request.directory.is_empty() { root.clone() } else { root.join(&request.directory) };
            let slug: String = format!("{profile}-{}", request.directory)
                .chars()
                .map(|character| if character.is_ascii_alphanumeric() || character == '-' { character } else { '_' })
                .collect();
            let values = Placeholders {
                root: directory.clone(),
                build_dir: git::data_directory(&root).join("builds").join("run").join(slug.trim_end_matches('-')),
                file_dir: directory.clone(),
                ..Placeholders::default()
            };
            let mut title = language["name"].as_str().unwrap_or(profile).to_string();
            if !request.directory.is_empty() {
                title.push_str(&format!(" · {}", request.directory));
            }
            let cmake_targets = rule["targets"] == "cmake";
            Ok(Plan { rule, values, working_directory: directory, title, cmake_targets })
        }
        other => Err(format!("Unknown run mode: {other}")),
    }
}

async fn perform(mut runner: Runner, context: RunContext, trust_store: Arc<TrustStore>, request: RunRequest, mut input: mpsc::UnboundedReceiver<Input>, debug: Option<DebugLaunch>) {
    let started = Instant::now();
    let result = perform_steps(&mut runner, &context, &trust_store, &request, &mut input).await;
    let elapsed = started.elapsed().as_millis() as u64;
    let payload = match result {
        Ok(Outcome::Ended(phase, code)) => json!({ "phase": phase, "code": code, "durationMs": elapsed }),
        Ok(Outcome::Debug(target)) => {
            let Some(DebugLaunch { manager, breakpoints }) = debug else {
                runner.info("The debugger is not available.");
                runner.emit("run-exit", json!({ "phase": "error", "code": null, "durationMs": elapsed }));
                return;
            };
            runner.info(&format!("Starting the debugger for {}", target.program));
            match manager.start(runner.events.clone(), target, breakpoints).await {
                // The session reports the program's exit under this run.
                Ok(crate::debug::Started::Session) => return,
                Ok(crate::debug::Started::Missing { tool, hint, installable }) => {
                    if installable {
                        runner.missing_tool(&tool);
                    }
                    let message = format!("No debugger is installed for this language. {hint}");
                    runner.info(&message);
                    json!({ "phase": "error", "code": null, "durationMs": elapsed, "message": message })
                }
                Err(message) => {
                    runner.info(&message);
                    json!({ "phase": "error", "code": null, "durationMs": elapsed, "message": message })
                }
            }
        }
        Err(message) => {
            runner.info(&message);
            json!({ "phase": "error", "code": null, "durationMs": elapsed, "message": message })
        }
    };
    runner.emit("run-exit", payload);
}

/// How a run's steps ended: with a phase (built, exited, build-failed, stopped) and exit code,
/// or built and ready for the debugger.
enum Outcome {
    Ended(&'static str, Option<i32>),
    Debug(crate::debug::DebugTarget),
}

/// The binary `cargo build` makes for the project: the one named like the package, else the first.
async fn cargo_binary(directory: &Path) -> Result<String, String> {
    let output = process::run("cargo", &["metadata", "--no-deps", "--format-version", "1"], directory).await?;
    if !output.success {
        return Err(format!("cargo metadata failed: {}", output.stderr.trim()));
    }
    let metadata: Value = serde_json::from_str(&output.stdout).map_err(|error| error.to_string())?;
    let packages = metadata["packages"].as_array().cloned().unwrap_or_default();
    let manifest = directory.join("Cargo.toml");
    // The package of this folder first (a workspace lists all of its members).
    let ordered = packages.iter().filter(|package| package["manifest_path"].as_str().is_some_and(|path| Path::new(path) == manifest)).chain(packages.iter());
    for package in ordered {
        let binaries: Vec<&str> = package["targets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|target| target["kind"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "bin")))
            .filter_map(|target| target["name"].as_str())
            .collect();
        let name = package["name"].as_str().unwrap_or("");
        if let Some(binary) = binaries.iter().find(|binary| **binary == name).or(binaries.first()) {
            return Ok(binary.to_string());
        }
    }
    Err("This Cargo project has no binary to debug".to_string())
}

/// The rule's "debug" section with its placeholders filled in.
async fn debug_target(runner: &Runner, rule: &Value, values: &mut Placeholders, working_directory: &Path, root: &Path, env: &HashMap<String, String>) -> Result<crate::debug::DebugTarget, String> {
    let debug = &rule["debug"];
    if !debug.is_object() {
        return Err(format!("Debugging is not available for {} yet", rule["name"].as_str().unwrap_or("this language")));
    }
    let program = debug["program"].as_str().unwrap_or("");
    if program.contains("{cargo_bin}") {
        values.cargo_bin = cargo_binary(working_directory).await?;
    }
    let cwd = debug["cwd"].as_str().map(|cwd| PathBuf::from(values.apply(cwd))).unwrap_or_else(|| working_directory.to_path_buf());
    Ok(crate::debug::DebugTarget {
        run_id: runner.id,
        project_root: root.to_path_buf(),
        adapters: strings(&debug["adapter"]),
        program: values.apply(program),
        args: values.command(&strings(&debug["args"])),
        cwd,
        env: env.clone(),
        launch: debug["launch"].clone(),
    })
}

/// Returns the phase it ended in (built, exited, build-failed, stopped) and the exit code.
async fn perform_steps(
    runner: &mut Runner,
    context: &RunContext,
    trust_store: &TrustStore,
    request: &RunRequest,
    input: &mut mpsc::UnboundedReceiver<Input>,
) -> Result<Outcome, String> {
    let root = PathBuf::from(&request.project_root);

    // Commands from .agentic_ide/config.json are used only once the user has trusted them.
    let detect = |ignore: bool| verify::detect(&context.core, &root, &root, &context.profiles_directory, ignore);
    let mut detection = detect(false).await?;
    let config_commands: Vec<String> = serde_json::from_value(detection["config"]["commands"].clone()).unwrap_or_default();
    if !config_commands.is_empty() && !trust_store.is_trusted(&root, &trust::commands_hash(&config_commands)).await {
        runner.info("Using the profile's commands: the project's .agentic_ide/config.json commands are not trusted yet (trust them in a verification run).");
        detection = detect(true).await?;
    }

    let Plan { rule, mut values, working_directory, title, cmake_targets: lists_targets } = plan(request, &detection)?;
    runner.emit("run-started", json!({ "title": title, "mode": request.mode }));

    for tool in strings(&rule["tools"]) {
        if toolchain::find_tool(&tool).is_none() {
            runner.missing_tool(&tool);
            return Err(format!("{tool} is not installed. {}", toolchain::install_hint(&tool)));
        }
    }
    let env: HashMap<String, String> = serde_json::from_value(rule["env"].clone()).unwrap_or_default();
    let format = rule["format"].as_str().unwrap_or("gcc").to_string();
    // Creates .agentic_ide with its .gitignore, so run builds never show up in git.
    git::ensure_data_directory(&root).await?;
    std::fs::create_dir_all(&values.build_dir).map_err(|error| format!("Cannot create the build folder: {error}"))?;

    match rule["scaffold"].as_str() {
        Some("cmake") => {
            std::fs::create_dir_all(&values.scaffold_dir).map_err(|error| error.to_string())?;
            let sources = c_family_sources(&values.file);
            if sources.len() > 1 {
                let names: Vec<String> = sources.iter().filter_map(|source| source.file_name()).map(|name| name.to_string_lossy().into_owned()).collect();
                runner.info(&format!("Building {} together: {}", sources.len(), names.join(", ")));
            }
            let cmake_lists = values.scaffold_dir.join("CMakeLists.txt");
            let content = scaffold_cmake(&sources, &values.file_stem, &include_directories(&values.file, &root));
            // An unchanged file keeps the build incremental; CMake re-configures itself when it changes.
            if std::fs::read_to_string(&cmake_lists).ok().as_deref() != Some(content.as_str()) {
                std::fs::write(&cmake_lists, content).map_err(|error| error.to_string())?;
            }
        }
        Some("javac") => {
            let (classpath, summary) = prepare_javac(&values, &root)?;
            runner.info(&summary);
            values.classpath = classpath;
        }
        _ => {}
    }
    if lists_targets {
        request_file_api(&values.build_dir)?;
    }

    // Configure once; afterwards the build tool notices changes itself (CMake re-runs on its own).
    let marker = values.build_dir.join(CONFIGURED_MARKER);
    if !marker.exists() {
        for command in commands(&rule["configure"]) {
            let arguments = values.command(&command);
            let (finished, log) = runner.run_command(&arguments, &working_directory, &env, "build", true, None).await?;
            match finished {
                Finished::Stopped => return Ok(Outcome::Ended("stopped", None)),
                Finished::Exited(Some(0)) => {}
                Finished::Exited(code) => {
                    runner.diagnostics(&context.core, &format, &log, &working_directory, &root).await;
                    if cmake_found_no_compiler(&log) {
                        runner.info(&format!("CMake found no C/C++ compiler. {}", toolchain::install_hint(toolchain::CXX_COMPILER)));
                        runner.missing_tool(toolchain::CXX_COMPILER);
                    }
                    return Ok(Outcome::Ended("build-failed", code));
                }
            }
        }
        let _ = std::fs::write(&marker, "");
    }

    if lists_targets {
        let targets = cmake_targets(&values.build_dir)?;
        if targets.is_empty() {
            return Err("This CMake project has no executable targets (add_executable).".to_string());
        }
        let chosen = request
            .target
            .as_ref()
            .and_then(|wanted| targets.iter().find(|target| &target.name == wanted))
            .unwrap_or(&targets[0])
            .clone();
        runner.emit("run-targets", json!({ "profile": request.profile, "directory": request.directory, "targets": targets, "selected": chosen.name }));
        values.target = chosen.name;
        values.executable = PathBuf::from(chosen.path);
    }

    let mut build_log = String::new();
    for command in commands(&rule["build"]) {
        let arguments = values.command(&command);
        let (finished, log) = runner.run_command(&arguments, &working_directory, &env, "build", true, None).await?;
        build_log.push_str(&log);
        match finished {
            Finished::Stopped => return Ok(Outcome::Ended("stopped", None)),
            Finished::Exited(Some(0)) => {}
            Finished::Exited(code) => {
                let count = runner.diagnostics(&context.core, &format, &build_log, &working_directory, &root).await;
                if count == 0 {
                    runner.info("The build failed. The messages above say why.");
                }
                return Ok(Outcome::Ended("build-failed", code));
            }
        }
    }
    runner.diagnostics(&context.core, &format, &build_log, &working_directory, &root).await;

    if request.build_only {
        return Ok(Outcome::Ended("built", Some(0)));
    }
    if request.debug {
        return debug_target(runner, &rule, &mut values, &working_directory, &root, &env).await.map(Outcome::Debug);
    }
    // Without a build step the runner compiles (java Main.java, go run): its errors are read too.
    let compiles_while_starting = commands(&rule["build"]).is_empty();
    let arguments = values.command(&strings(&rule["run"]));
    let (finished, log) = runner.run_command(&arguments, &working_directory, &env, "stdout", compiles_while_starting, Some(input)).await?;
    if compiles_while_starting && !matches!(finished, Finished::Exited(Some(0)) | Finished::Stopped) {
        runner.diagnostics(&context.core, &format, &log, &working_directory, &root).await;
    }
    Ok(match finished {
        Finished::Stopped => Outcome::Ended("stopped", None),
        Finished::Exited(code) => Outcome::Ended("exited", code),
    })
}

/// CMake's messages when no compiler is installed (or Visual Studio has no C++ workload).
fn cmake_found_no_compiler(log: &str) -> bool {
    ["No CMAKE_CXX_COMPILER could be found", "No CMAKE_C_COMPILER could be found", "could not find any instance of Visual Studio", "No C++ compiler", "CMAKE_CXX_COMPILER not set"]
        .iter()
        .any(|message| log.contains(message))
}

/// The CMake targets already known for a project, without building (empty until the first build).
pub fn known_targets(project_root: &Path, profile: &str, directory: &str) -> Vec<Target> {
    let slug: String = format!("{profile}-{directory}")
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() || character == '-' { character } else { '_' })
        .collect();
    let build_dir = git::data_directory(project_root).join("builds").join("run").join(slug.trim_end_matches('-'));
    cmake_targets(&build_dir).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    use std::time::Duration;

    #[derive(Default)]
    struct Recorder {
        events: StdMutex<Vec<(String, Value)>>,
    }

    impl RunEvents for Recorder {
        fn emit(&self, event: &str, payload: Value) {
            self.events.lock().unwrap().push((event.to_string(), payload));
        }
    }

    impl Recorder {
        fn output(&self) -> String {
            self.events
                .lock()
                .unwrap()
                .iter()
                .filter(|(event, _)| event == "run-output")
                .map(|(_, payload)| payload["text"].as_str().unwrap_or("").to_string())
                .collect()
        }

        fn find(&self, name: &str) -> Option<Value> {
            self.events.lock().unwrap().iter().find(|(event, _)| event == name).map(|(_, payload)| payload.clone())
        }
    }

    #[test]
    fn program_names_are_valid_cmake_targets() {
        assert_eq!(program_name("main"), "main");
        assert_eq!(program_name("two sum-2"), "two_sum_2");
        assert_eq!(program_name("1a"), "p_1a");
        let cmake = scaffold_cmake(&[PathBuf::from("C:\\code\\a b.cpp"), PathBuf::from("C:\\code\\list.cpp")], "a_b", &[PathBuf::from("C:\\code")]);
        assert!(cmake.contains("add_executable(a_b\n    \"C:/code/a b.cpp\"\n    \"C:/code/list.cpp\"\n)"), "{cmake}");
        assert!(cmake.contains("target_include_directories(a_b PRIVATE\n    \"C:/code\"\n)"));
    }

    #[test]
    fn main_functions_are_told_apart_from_other_code() {
        assert!(defines_main("int main()\n{\n}\n"));
        assert!(defines_main("int main(int argc, char** argv) {}"));
        assert!(defines_main("auto main() -> int { return 0; }"));
        assert!(!defines_main("void insertLast(int value, list* l) { domain(); }"));
        assert!(!defines_main("// int main() was here\nint helper();"));
        assert!(!defines_main("/* int main() */ int helper();"));
        assert!(!defines_main("int helper() { return main(); }"));
        assert!(!defines_main("int remain(int x);"));
    }

    #[test]
    fn c_programs_build_with_their_companion_files() {
        let root = std::env::temp_dir().join(format!("agentic_run_companions_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("include")).unwrap();
        std::fs::write(root.join("main.c"), "#include \"list.h\"\nint main(void) { return 0; }\n").unwrap();
        std::fs::write(root.join("list.c"), "void insertLast(int v) {}\n").unwrap();
        std::fs::write(root.join("exercise2.c"), "int main(void) { return 2; }\n").unwrap();
        std::fs::write(root.join("notes.txt"), "").unwrap();
        let sources = c_family_sources(&root.join("main.c"));
        let names: Vec<String> = sources.iter().map(|source| source.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["main.c", "list.c"]);
        assert_eq!(include_directories(&root.join("main.c"), &root), vec![root.clone(), root.join("include")]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn java_without_a_build_tool_compiles_its_source_root_with_lib_jars() {
        let root = std::env::temp_dir().join(format!("agentic_run_javac_unit_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src/shop/ui")).unwrap();
        std::fs::create_dir_all(root.join("src/shop/model")).unwrap();
        std::fs::create_dir_all(root.join("lib")).unwrap();
        std::fs::create_dir_all(root.join("out/shop")).unwrap();
        std::fs::write(root.join("src/shop/ui/Main.java"), "package shop.ui;\npublic class Main {}\n").unwrap();
        std::fs::write(root.join("src/shop/model/Cart.java"), "package shop.model;\npublic class Cart {}\n").unwrap();
        std::fs::write(root.join("out/shop/Old.java"), "").unwrap();
        std::fs::write(root.join("lib/flatlaf-3.5.jar"), "").unwrap();

        let file = root.join("src/shop/ui/Main.java");
        assert_eq!(java_main_class(&file), "shop.ui.Main");
        assert_eq!(java_source_root(&file, "shop.ui.Main"), root.join("src"));
        let build_dir = root.join(".agentic_ide/builds/run/x");
        std::fs::create_dir_all(&build_dir).unwrap();
        let values = Placeholders { file: file.clone(), main_class: "shop.ui.Main".into(), build_dir: build_dir.clone(), ..Placeholders::default() };
        let (classpath, summary) = prepare_javac(&values, &root).unwrap();
        let listed = std::fs::read_to_string(build_dir.join("sources.txt")).unwrap();
        assert_eq!(listed.lines().count(), 2, "{listed}");
        assert!(!listed.contains("Old.java"));
        assert!(classpath.contains("flatlaf-3.5.jar") && classpath.contains("classes"));
        assert_eq!(summary, "Compiling 2 Java files from src, with 1 library from lib/");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn java_files_in_a_maven_project_run_through_maven() {
        let root = std::env::temp_dir().join(format!("agentic_run_maven_{}", std::process::id()));
        let sources = root.join("shop/src/main/java/shop/ui");
        std::fs::create_dir_all(&sources).unwrap();
        std::fs::write(root.join("shop/pom.xml"), "<project/>").unwrap();
        std::fs::write(sources.join("Main.java"), "// GUI\npackage shop.ui;\n\npublic class Main {}\n").unwrap();
        std::fs::write(root.join("Script.java"), "public class Script {}\n").unwrap();

        let detection = json!({ "run_files": [
            { "profile": "java", "name": "Java", "extensions": [".java"], "project_markers": ["pom.xml"], "run": ["mvn", "exec:java", "-Dexec.mainClass={main_class}"] },
            { "profile": "java", "name": "Java", "extensions": [".java"], "run": ["java", "{file}"] }
        ]});
        let request = |file: &str| RunRequest { project_root: root.to_string_lossy().into_owned(), mode: "file".into(), file: Some(file.into()), profile: None, directory: String::new(), target: None, build_only: false, debug: false };

        let maven = plan(&request("shop/src/main/java/shop/ui/Main.java"), &detection).unwrap();
        assert_eq!(maven.values.command(&strings(&maven.rule["run"]))[2], "-Dexec.mainClass=shop.ui.Main");
        assert_eq!(maven.working_directory, root.join("shop"));

        let plain = plan(&request("Script.java"), &detection).unwrap();
        assert_eq!(plain.rule["run"][0], "java");
        assert_eq!(plain.values.main_class, "Script");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cmake_messages_about_missing_compilers_are_recognised() {
        assert!(cmake_found_no_compiler("CMake Error at CMakeLists.txt:2 (project):\n  No CMAKE_CXX_COMPILER could be found.\n"));
        assert!(cmake_found_no_compiler("Generator\n\n    Visual Studio 17 2022\n\n  could not find any instance of Visual Studio.\n"));
        assert!(!cmake_found_no_compiler("-- Configuring done (0.2s)\n"));
    }

    #[test]
    fn placeholders_expand_inside_arguments() {
        let values = Placeholders {
            root: "/p".into(),
            build_dir: "/p/.b".into(),
            file: "/p/x.rs".into(),
            file_stem: "x".into(),
            ..Placeholders::default()
        };
        assert_eq!(values.command(&["-o".into(), "{build_dir}/{file_stem}".into(), "{file}".into()]), vec!["-o", "/p/.b/x", "/p/x.rs"]);
    }

    #[test]
    fn diagnostic_paths_become_project_relative() {
        let root = std::env::temp_dir().join(format!("agentic_run_paths_{}", std::process::id()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.go"), "").unwrap();
        assert_eq!(project_path("./main.go", &root.join("src"), &root), "src/main.go");
        assert_eq!(project_path(&root.join("src/main.go").to_string_lossy(), &root, &root), "src/main.go");
        assert!(Path::new(&project_path("/usr/include/stdio.h", &root, &root)).is_absolute());
        let _ = std::fs::remove_dir_all(root);
    }

    async fn setup(name: &str) -> Option<(RunManager, RunContext, Arc<TrustStore>, Arc<Recorder>, PathBuf)> {
        let core = Arc::new(CoreBridge::spawn(crate::core_bridge::locate_core()?).await.ok()?);
        let root = std::env::temp_dir().join(format!("agentic_run_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).ok()?;
        let context = RunContext { core, profiles_directory: root.join("no-profiles") };
        let trust_store = Arc::new(TrustStore::new(&root.join("app-data")));
        Some((RunManager::default(), context, trust_store, Arc::new(Recorder::default()), root))
    }

    async fn wait_for_exit(recorder: &Recorder) -> Value {
        for _ in 0..1200 {
            if let Some(exit) = recorder.find("run-exit") {
                return exit;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the run did not finish; output:\n{}", recorder.output());
    }

    fn file_request(root: &Path, file: &str) -> RunRequest {
        RunRequest { project_root: root.to_string_lossy().into_owned(), mode: "file".into(), file: Some(file.into()), profile: None, directory: String::new(), target: None, build_only: false, debug: false }
    }

    #[tokio::test]
    async fn python_file_reads_input_and_prints() {
        let Some((manager, context, trust, recorder, root)) = setup("python").await else { return };
        if toolchain::find_tool("python3").is_none() {
            return;
        }
        std::fs::write(root.join("hello.py"), "name = input('Name? ')\nprint(f'Hello, {name}!')\n").unwrap();
        manager.start(context, trust, recorder.clone(), file_request(&root, "hello.py"), None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(recorder.output().contains("Name? "), "a prompt without a newline must arrive: {}", recorder.output());
        assert!(manager.send_input("Arthur\n".into()).await);
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited");
        assert_eq!(exit["code"], 0);
        assert!(recorder.output().contains("Hello, Arthur!"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cpp_file_builds_through_cmake_and_reports_errors() {
        let Some((manager, context, trust, recorder, root)) = setup("cpp").await else { return };
        if toolchain::find_tool("cmake").is_none() {
            return;
        }
        std::fs::write(root.join("two sum.cpp"), "#include <iostream>\nint main()\n{\n    int a = 0;\n    int b = 0;\n    std::cin >> a >> b;\n    std::cout << a + b << std::endl;\n}\n").unwrap();
        manager.start(context, trust.clone(), recorder.clone(), file_request(&root, "two sum.cpp"), None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        // Input typed before the program starts waits in the channel.
        manager.send_input("2 40\n".into()).await;
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited", "{}", recorder.output());
        assert!(recorder.output().contains("42"), "{}", recorder.output());

        // A compile error: the program does not start and the error links to its line.
        std::fs::write(root.join("broken.cpp"), "int main()\n{\n    return missing;\n}\n").unwrap();
        let recorder = Arc::new(Recorder::default());
        let context = RunContext { core: CoreBridge::spawn(crate::core_bridge::locate_core().unwrap()).await.unwrap().into(), profiles_directory: root.join("none") };
        manager.start(context, trust, recorder.clone(), file_request(&root, "broken.cpp"), None).await.unwrap();
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "build-failed");
        let diagnostics = recorder.find("run-diagnostics").expect("diagnostics");
        assert_eq!(diagnostics["diagnostics"][0]["file"], "broken.cpp");
        assert_eq!(diagnostics["diagnostics"][0]["line"], 3);
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    async fn wait_for_event(recorder: &Recorder, what: impl Fn(&str, &Value) -> bool) -> Value {
        for _ in 0..1200 {
            if let Some((_, payload)) = recorder.events.lock().unwrap().iter().find(|(event, payload)| what(event, payload)) {
                return payload.clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("no such event; output:\n{}", recorder.output());
    }

    /// Debug: the file is built like Run builds it, then the debugger starts it under the same run,
    /// stops at the breakpoint, and the program's exit ends the run.
    #[cfg(unix)]
    #[tokio::test]
    async fn debug_builds_the_file_then_stops_at_a_breakpoint() {
        let Some((manager, context, trust, recorder, root)) = setup("debug_cpp").await else { return };
        if toolchain::find_tool("cmake").is_none() || (toolchain::find_tool("lldb-dap").is_none() && toolchain::find_tool("gdb").is_none()) {
            return;
        }
        std::fs::write(root.join("main.cpp"), "#include <iostream>\nint main()\n{\n    int answer = 42;\n    std::cout << answer << std::endl;\n}\n").unwrap();
        let debugger = Arc::new(crate::debug::DebugManager::default());
        let launch = DebugLaunch { manager: debugger.clone(), breakpoints: HashMap::from([("main.cpp".to_string(), vec![json!({ "line": 5 })])]) };
        let request = RunRequest { debug: true, ..file_request(&root, "main.cpp") };
        let id = manager.start(context, trust, recorder.clone(), request, Some(launch)).await.unwrap();
        let stopped = wait_for_event(&recorder, |event, payload| event == "debug-event" && payload["event"] == "stopped").await;
        assert!(recorder.find("run-exit").is_none(), "the run goes on while the program is paused");
        let stack = debugger.request("stackTrace", json!({ "threadId": stopped["body"]["threadId"] })).await.unwrap();
        assert_eq!(stack["stackFrames"][0]["line"], 5);
        debugger.request("continue", json!({ "threadId": stopped["body"]["threadId"] })).await.unwrap();
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["runId"], id);
        assert_eq!(exit["phase"], "exited");
        assert!(recorder.output().contains("42"), "{}", recorder.output());
        let _ = std::fs::remove_dir_all(root);
    }

    /// A Cargo project is debugged through the binary `cargo build` made ({cargo_bin}).
    #[cfg(unix)]
    #[tokio::test]
    async fn debug_finds_the_cargo_binary() {
        let Some((manager, context, trust, recorder, root)) = setup("debug_cargo").await else { return };
        if toolchain::find_tool("cargo").is_none() || toolchain::find_tool("lldb-dap").is_none() {
            return;
        }
        std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"shop-app\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[[bin]]\nname = \"shop\"\npath = \"src/main.rs\"\n").unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {\n    let total = 2 + 3;\n    println!(\"total {total}\");\n}\n").unwrap();
        let debugger = Arc::new(crate::debug::DebugManager::default());
        let launch = DebugLaunch { manager: debugger.clone(), breakpoints: HashMap::new() };
        let request = RunRequest { project_root: root.to_string_lossy().into_owned(), mode: "project".into(), file: None, profile: Some("rust".into()), directory: String::new(), target: None, build_only: false, debug: true };
        manager.start(context, trust, recorder.clone(), request, Some(launch)).await.unwrap();
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited", "{}", recorder.output());
        assert!(recorder.output().contains("Starting the debugger for") && recorder.output().contains("debug/shop"), "{}", recorder.output());
        assert!(recorder.output().contains("total 5"), "{}", recorder.output());
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cmake_project_lists_targets_and_runs_the_chosen_one() {
        let Some((manager, context, trust, recorder, root)) = setup("cmake").await else { return };
        if toolchain::find_tool("cmake").is_none() {
            return;
        }
        std::fs::write(
            root.join("CMakeLists.txt"),
            "cmake_minimum_required(VERSION 3.20)\nproject(demo CXX)\nadd_executable(server server.cpp)\nadd_executable(client client.cpp)\nadd_library(util STATIC util.cpp)\n",
        )
        .unwrap();
        std::fs::write(root.join("server.cpp"), "#include <cstdio>\nint main() { std::puts(\"server up\"); }\n").unwrap();
        std::fs::write(root.join("client.cpp"), "#include <cstdio>\nint main() { std::puts(\"client up\"); return 3; }\n").unwrap();
        std::fs::write(root.join("util.cpp"), "int util() { return 1; }\n").unwrap();

        let request = RunRequest {
            project_root: root.to_string_lossy().into_owned(),
            mode: "project".into(),
            file: None,
            profile: Some("cpp".into()),
            directory: String::new(),
            target: Some("server".into()),
            build_only: false,
            debug: false,
        };
        manager.start(context, trust, recorder.clone(), request, None).await.unwrap();
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited", "{}", recorder.output());
        assert!(recorder.output().contains("server up"));
        let targets = recorder.find("run-targets").unwrap();
        let names: Vec<&str> = targets["targets"].as_array().unwrap().iter().map(|target| target["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["client", "server"]);
        assert_eq!(known_targets(&root, "cpp", "").len(), 2);
        let _ = std::fs::remove_dir_all(root);
    }

    /// Runs a small interactive program in every language whose tools are installed.
    /// cargo test every_language -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn every_language_runs_an_interactive_file() {
        let programs = [
            ("hello.rs", "use std::io::stdin;\nfn main() {\n    let mut line = String::new();\n    stdin().read_line(&mut line).unwrap();\n    println!(\"Hello, {}!\", line.trim());\n}\n"),
            ("hello.go", "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tvar name string\n\tfmt.Scanln(&name)\n\tfmt.Printf(\"Hello, %s!\\n\", name)\n}\n"),
            ("hello.js", "process.stdin.once('data', (data) => { console.log(`Hello, ${data.toString().trim()}!`); process.exit(0); });\n"),
            ("hello.ts", "const greet = (name: string): string => `Hello, ${name}!`;\nprocess.stdin.once('data', (data) => { console.log(greet(data.toString().trim())); process.exit(0); });\n"),
            ("Hello.java", "import java.util.Scanner;\n\npublic class Hello\n{\n    public static void main(String[] args)\n    {\n        System.out.println(\"Hello, \" + new Scanner(System.in).nextLine() + \"!\");\n    }\n}\n"),
            ("hello.c", "#include <stdio.h>\nint main(void)\n{\n    char name[64];\n    if(scanf(\"%63s\", name) == 1)\n        printf(\"Hello, %s!\\n\", name);\n    return 0;\n}\n"),
        ];
        for (file, source) in programs {
            let Some((manager, context, trust, recorder, root)) = setup(&format!("lang_{}", file.replace('.', "_"))).await else { return };
            std::fs::write(root.join(file), source).unwrap();
            manager.start(context, trust, recorder.clone(), file_request(&root, file), None).await.unwrap();
            manager.send_input("Arthur\n".into()).await;
            let exit = wait_for_exit(&recorder).await;
            let output = recorder.output();
            let ok = output.contains("Hello, Arthur!");
            println!("{file:<11} {:<8} {}", exit["phase"].as_str().unwrap_or(""), if ok { "Hello, Arthur!" } else { output.lines().last().unwrap_or("") });
            let _ = std::fs::remove_dir_all(root);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn multi_file_c_program_runs_next_to_other_exercises() {
        let Some((manager, context, trust, recorder, root)) = setup("multi_c").await else { return };
        if toolchain::find_tool("cmake").is_none() {
            return;
        }
        std::fs::write(root.join("list.h"), "#pragma once\ntypedef struct list { int count; } list;\nvoid insertLast(int value, list* l);\n").unwrap();
        std::fs::write(root.join("list.c"), "#include \"list.h\"\nvoid insertLast(int value, list* l)\n{\n    l->count += value;\n}\n").unwrap();
        std::fs::write(root.join("main.c"), "#include <stdio.h>\n#include \"list.h\"\nint main(void)\n{\n    list l = {0};\n    insertLast(5, &l);\n    insertLast(10, &l);\n    printf(\"count %d\\n\", l.count);\n    return 0;\n}\n").unwrap();
        std::fs::write(root.join("exercise2.c"), "#include <stdio.h>\nint main(void)\n{\n    puts(\"exercise 2\");\n    return 0;\n}\n").unwrap();

        manager.start(context, trust, recorder.clone(), file_request(&root, "main.c"), None).await.unwrap();
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited", "{}", recorder.output());
        assert!(recorder.output().contains("count 15"), "{}", recorder.output());
        assert!(recorder.output().contains("Building 2 together: main.c, list.c"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn java_project_without_maven_runs_with_its_lib_jars() {
        let Some((manager, context, trust, recorder, root)) = setup("javac").await else { return };
        let (Some(javac), Some(jar)) = (toolchain::find_tool("javac"), toolchain::find_tool("jar")) else { return };
        // A library jar, as a course would hand it out.
        let library = root.join("library-source");
        std::fs::create_dir_all(library.join("greet")).unwrap();
        std::fs::write(library.join("greet/Greeter.java"), "package greet;\npublic class Greeter\n{\n    public static String hello(String name)\n    {\n        return \"Hello, \" + name + \"!\";\n    }\n}\n").unwrap();
        assert!(std::process::Command::new(&javac).args(["-d", "classes", "greet/Greeter.java"]).current_dir(&library).status().unwrap().success());
        std::fs::create_dir_all(root.join("lib")).unwrap();
        assert!(std::process::Command::new(&jar).args(["cf", root.join("lib/greeter.jar").to_str().unwrap(), "-C", "classes", "."]).current_dir(&library).status().unwrap().success());
        std::fs::remove_dir_all(&library).unwrap();

        std::fs::create_dir_all(root.join("src/shop/model")).unwrap();
        std::fs::create_dir_all(root.join("src/shop/ui")).unwrap();
        std::fs::write(root.join("src/shop/model/Cart.java"), "package shop.model;\npublic class Cart\n{\n    public int items = 3;\n}\n").unwrap();
        std::fs::write(
            root.join("src/shop/ui/Main.java"),
            "package shop.ui;\nimport java.util.Scanner;\nimport shop.model.Cart;\nimport greet.Greeter;\npublic class Main\n{\n    public static void main(String[] args)\n    {\n        String name = new Scanner(System.in).nextLine();\n        System.out.println(Greeter.hello(name) + \" items: \" + new Cart().items);\n    }\n}\n",
        )
        .unwrap();

        manager.start(context, trust, recorder.clone(), file_request(&root, "src/shop/ui/Main.java"), None).await.unwrap();
        manager.send_input("Arthur\n".into()).await;
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "exited", "{}", recorder.output());
        assert!(recorder.output().contains("Hello, Arthur! items: 3"), "{}", recorder.output());
        assert!(recorder.output().contains("Compiling 2 Java files from src, with 1 library from lib/"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_kills_the_whole_process_tree() {
        let Some((manager, context, trust, recorder, root)) = setup("stop").await else { return };
        if toolchain::find_tool("python3").is_none() {
            return;
        }
        // The program starts a grandchild that would outlive a plain kill of the child.
        std::fs::write(root.join("spawn.py"), "import subprocess, time\nsubprocess.Popen(['sleep', '60'])\nprint('started', flush=True)\ntime.sleep(60)\n").unwrap();
        manager.start(context, trust, recorder.clone(), file_request(&root, "spawn.py"), None).await.unwrap();
        for _ in 0..100 {
            if recorder.output().contains("started") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(manager.stop().await);
        let exit = wait_for_exit(&recorder).await;
        assert_eq!(exit["phase"], "stopped");
        let survivors = std::process::Command::new("pgrep").args(["-f", "^sleep 60$"]).output().unwrap();
        assert!(survivors.stdout.is_empty(), "sleep survived the stop");
        let _ = std::fs::remove_dir_all(root);
    }
}
