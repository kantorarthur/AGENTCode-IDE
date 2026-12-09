//! Language servers (clangd, basedpyright, rust-analyzer, gopls, jdtls) for autocomplete, live errors,
//! hover and go to definition. Which server a language uses comes from the "lsp" section of its
//! profile. The backend starts servers, frames LSP messages (JSON-RPC with a Content-Length header)
//! and answers the server's own requests; the frontend's small LSP client (app/src/lib/lsp.ts)
//! turns them into Monaco features.

use crate::core_bridge::CoreBridge;
use crate::trust::TrustStore;
use crate::{compile_db, git, managed, process, toolchain, verify};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Mutex};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(120);
const DETECTION_CACHE: Duration = Duration::from_secs(20);
const STDERR_KEPT: usize = 4000;

/// Where server events go: Tauri events in the app, a recorder in tests.
pub trait LspEvents: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: Value);
}

impl LspEvents for tauri::AppHandle {
    fn emit(&self, event: &str, payload: Value) {
        let _ = tauri::Emitter::emit(self, event, payload);
    }
}

type Pending = Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>;

pub struct Server {
    pub key: String,
    pub name: String,
    pub root: PathBuf,
    writer: mpsc::UnboundedSender<Value>,
    pending: Arc<Pending>,
    next_id: AtomicI64,
    capabilities: Mutex<Value>,
    stopping: Arc<AtomicBool>,
    /// Cleared when the process ends; a dead server is replaced on the next open.
    alive: Arc<AtomicBool>,
    child: Mutex<Option<tokio::process::Child>>,
}

/// What the frontend needs to use a server for one document.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    pub server: String,
    pub name: String,
    pub root_uri: String,
    pub project_uri: String,
    pub uri: String,
    pub capabilities: Value,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MissingServer {
    pub tool: String,
    pub hint: String,
    pub installable: bool,
    pub language: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenOutcome {
    Ready(OpenedDocument),
    Missing(MissingServer),
    /// Starting the server would run code of the project, which the user has not allowed yet.
    Untrusted { tool: String },
    /// No profile has a language server for this editor language (Monaco may still help).
    None,
}

pub fn file_uri(path: &Path) -> String {
    url::Url::from_file_path(path).map(|url| url.to_string()).unwrap_or_else(|_| format!("file://{}", path.to_string_lossy().replace('\\', "/")))
}

/// Answers a workspace/configuration item from the profile's settings: "python.analysis" is taken
/// as written; "python" collects every "python.*" key into one object.
fn configuration_for(settings: &Value, section: Option<&str>) -> Value {
    let Some(section) = section else { return settings.clone() };
    if let Some(value) = settings.get(section) {
        return value.clone();
    }
    let prefix = format!("{section}.");
    let mut collected = serde_json::Map::new();
    for (key, value) in settings.as_object().into_iter().flatten() {
        if let Some(rest) = key.strip_prefix(&prefix) {
            collected.insert(rest.to_string(), value.clone());
        }
    }
    if collected.is_empty() {
        Value::Null
    } else {
        Value::Object(collected)
    }
}

fn client_capabilities() -> Value {
    json!({
        "general": { "positionEncodings": ["utf-16"] },
        "textDocument": {
            "synchronization": { "didSave": true, "dynamicRegistration": false },
            "completion": {
                "contextSupport": true,
                "completionItem": {
                    "snippetSupport": true,
                    "insertReplaceSupport": true,
                    "labelDetailsSupport": true,
                    "documentationFormat": ["markdown", "plaintext"],
                    "resolveSupport": { "properties": ["documentation", "detail"] }
                }
            },
            "hover": { "contentFormat": ["markdown", "plaintext"] },
            "signatureHelp": {
                "contextSupport": true,
                "signatureInformation": {
                    "documentationFormat": ["markdown", "plaintext"],
                    "parameterInformation": { "labelOffsetSupport": true },
                    "activeParameterSupport": true
                }
            },
            "definition": { "linkSupport": true },
            "declaration": { "linkSupport": true },
            "references": {},
            "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
            "formatting": {},
            "rename": { "prepareSupport": true },
            "publishDiagnostics": { "relatedInformation": true }
        },
        "workspace": { "configuration": true, "workspaceFolders": true, "workspaceEdit": { "documentChanges": true } },
        "window": { "workDoneProgress": true }
    })
}

async fn write_message(stdin: &mut tokio::process::ChildStdin, message: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(message)?;
    stdin.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes()).await?;
    stdin.write_all(&body).await?;
    stdin.flush().await
}

/// Reads one framed message; None at the end of the stream.
async fn read_message<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R) -> Option<Value> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await.ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(value) = line.strip_prefix("Content-Length:") {
            length = value.trim().parse::<usize>().ok();
        }
    }
    let mut body = vec![0u8; length?];
    reader.read_exact(&mut body).await.ok()?;
    serde_json::from_slice(&body).ok()
}

impl Server {
    async fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.insert(id, sender);
        self.writer
            .send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .map_err(|_| format!("{} has stopped", self.name))?;
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(format!("{} has stopped", self.name)),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                // Tell the server the answer is no longer wanted.
                let _ = self.writer.send(json!({ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": id } }));
                Err(format!("{} did not answer {method} in time", self.name))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.writer
            .send(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
            .map_err(|_| format!("{} has stopped", self.name))
    }

    async fn stop(&self, events: &Arc<dyn LspEvents>) {
        self.stopping.store(true, Ordering::Relaxed);
        if self.alive.load(Ordering::Relaxed) {
            let _ = self.request("shutdown", Value::Null, Duration::from_secs(3)).await;
            let _ = self.notify("exit", Value::Null);
        }
        if let Some(mut child) = self.child.lock().await.take() {
            // A polite exit first; servers that hang are killed.
            if tokio::time::timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
        }
        emit_status(events, &self.key, &self.name, "stopped", "");
    }
}

/// The language server for one editor language in one folder of the project.
struct Choice {
    key: String,
    name: String,
    root: PathBuf,
    lsp: Value,
}

#[derive(Default)]
pub struct LspManager {
    servers: Mutex<HashMap<String, Arc<Server>>>,
    /// Servers being started, so two documents opening at once start one server.
    starting: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    detections: Mutex<HashMap<PathBuf, (Instant, Value)>>,
}

pub struct LspContext {
    pub core: Arc<CoreBridge>,
    pub profiles_directory: PathBuf,
    pub trust: Arc<TrustStore>,
    pub events: Arc<dyn LspEvents>,
}

/// Whether one of these build files is where the server looks for a project: in its folder, the
/// folders right inside it, or those above it up to the project's.
fn has_build_file(folder: &Path, project_root: &Path, names: &[&str]) -> bool {
    let here = |folder: &Path| names.iter().any(|name| folder.join(name).exists());
    folder.ancestors().take_while(|above| above.starts_with(project_root)).any(here)
        || std::fs::read_dir(folder).into_iter().flatten().flatten().any(|entry| here(&entry.path()))
}

fn slug(text: &str) -> String {
    text.chars().map(|character| if character.is_ascii_alphanumeric() || character == '-' { character } else { '_' }).collect()
}

impl LspManager {
    async fn detection(&self, context: &LspContext, project_root: &Path) -> Result<Value, String> {
        if let Some((time, detection)) = self.detections.lock().await.get(project_root) {
            if time.elapsed() < DETECTION_CACHE {
                return Ok(detection.clone());
            }
        }
        let detection = verify::detect(&context.core, project_root, project_root, &context.profiles_directory, true).await?;
        self.detections.lock().await.insert(project_root.to_path_buf(), (Instant::now(), detection.clone()));
        Ok(detection)
    }

    /// The detected language whose folder holds the file wins; otherwise any profile's server for
    /// the editor language, rooted at the project.
    fn choose(detection: &Value, project_root: &Path, relative_path: &str, language: &str) -> Option<Choice> {
        let mut best: Option<(usize, Choice)> = None;
        for detected in detection["languages"].as_array().into_iter().flatten() {
            let lsp = &detected["lsp"];
            let serves = lsp["languages"].as_array().is_some_and(|languages| languages.iter().any(|candidate| candidate == language));
            if !serves {
                continue;
            }
            let directory = detected["directory"].as_str().unwrap_or("");
            let inside = directory.is_empty() || relative_path.starts_with(&format!("{directory}/"));
            if !inside || best.as_ref().is_some_and(|(length, _)| *length > directory.len()) {
                continue;
            }
            let profile = detected["id"].as_str().unwrap_or("");
            best = Some((
                directory.len(),
                Choice {
                    key: format!("{profile}:{directory}"),
                    name: lsp["command"][0].as_str().unwrap_or(profile).to_string(),
                    root: if directory.is_empty() { project_root.to_path_buf() } else { project_root.join(directory) },
                    lsp: lsp.clone(),
                },
            ));
        }
        if let Some((_, choice)) = best {
            return Some(choice);
        }
        let lsp = detection["lsp_by_language"].get(language)?;
        let profile = lsp["profile"].as_str().unwrap_or(language);
        Some(Choice { key: format!("{profile}:"), name: lsp["command"][0].as_str().unwrap_or(profile).to_string(), root: project_root.to_path_buf(), lsp: lsp.clone() })
    }

    /// The server for a document, started if needed. The frontend then sends didOpen itself.
    pub async fn open(&self, context: &LspContext, project_root: &Path, relative_path: &str, language: &str) -> Result<OpenOutcome, String> {
        let detection = self.detection(context, project_root).await?;
        let Some(choice) = Self::choose(&detection, project_root, relative_path, language) else {
            return Ok(OpenOutcome::None);
        };
        for tool in choice.lsp["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if managed::needs_java(tool) {
                return Ok(OpenOutcome::Missing(MissingServer {
                    tool: "java".to_string(),
                    hint: managed::JAVA_HINT.to_string(),
                    installable: toolchain::can_install("java"),
                    language: language.to_string(),
                }));
            }
            if toolchain::find_tool(tool).is_none() {
                return Ok(OpenOutcome::Missing(MissingServer {
                    tool: tool.to_string(),
                    hint: toolchain::install_hint(tool),
                    installable: toolchain::can_install(tool),
                    language: language.to_string(),
                }));
            }
        }

        let build_files: Vec<&str> = choice.lsp["runs_project_code"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if has_build_file(&choice.root, project_root, &build_files) && !context.trust.may_run(&choice.name, project_root).await {
            return Ok(OpenOutcome::Untrusted { tool: choice.name });
        }

        let server = self.server_for(context, project_root, choice).await?;
        let capabilities = server.capabilities.lock().await.clone();
        Ok(OpenOutcome::Ready(OpenedDocument {
            server: server.key.clone(),
            name: server.name.clone(),
            root_uri: file_uri(&server.root),
            project_uri: file_uri(project_root),
            uri: file_uri(&project_root.join(relative_path)),
            capabilities,
        }))
    }

    async fn server_for(&self, context: &LspContext, project_root: &Path, choice: Choice) -> Result<Arc<Server>, String> {
        let gate = self.starting.lock().await.entry(choice.key.clone()).or_default().clone();
        let _starting = gate.lock().await;
        if let Some(server) = self.servers.lock().await.get(&choice.key) {
            if server.alive.load(Ordering::Relaxed) {
                return Ok(server.clone());
            }
        }
        let server = start(context, project_root, &choice).await?;
        self.servers.lock().await.insert(choice.key.clone(), server.clone());
        Ok(server)
    }

    pub async fn get(&self, key: &str) -> Result<Arc<Server>, String> {
        self.servers.lock().await.get(key).cloned().ok_or_else(|| "The language server is not running".to_string())
    }

    pub async fn request(&self, key: &str, method: &str, params: Value) -> Result<Value, String> {
        self.get(key).await?.request(method, params, REQUEST_TIMEOUT).await
    }

    pub async fn notify(&self, key: &str, method: &str, params: Value) -> Result<(), String> {
        self.get(key).await?.notify(method, params)
    }

    /// Stops one server (to restart it, the frontend opens its documents again).
    pub async fn stop(&self, context: &LspContext, key: &str) {
        let server = self.servers.lock().await.remove(key);
        if let Some(server) = server {
            server.stop(&context.events).await;
        }
    }

    /// Stops the servers started as `program` (before it is updated or removed); each one starts
    /// again, from the new copy, when a document needs it.
    pub async fn stop_named(&self, context: &LspContext, program: &str) {
        let servers: Vec<Arc<Server>> = {
            let mut servers = self.servers.lock().await;
            let keys: Vec<String> = servers.iter().filter(|(_, server)| server.name == program).map(|(key, _)| key.clone()).collect();
            keys.iter().filter_map(|key| servers.remove(key)).collect()
        };
        for server in servers {
            server.stop(&context.events).await;
        }
    }

    pub async fn stop_all(&self, context: &LspContext) {
        let servers: Vec<Arc<Server>> = self.servers.lock().await.drain().map(|(_, server)| server).collect();
        for server in servers {
            server.stop(&context.events).await;
        }
        self.detections.lock().await.clear();
    }

    /// When the app closes: language servers must not outlive it.
    pub async fn kill_all(&self) {
        let servers: Vec<Arc<Server>> = self.servers.lock().await.drain().map(|(_, server)| server).collect();
        for server in servers {
            server.stopping.store(true, Ordering::Relaxed);
            if let Some(mut child) = server.child.lock().await.take() {
                let _ = child.kill().await;
            }
        }
    }

    /// Rebuilds compile_commands.json, for example after CMakeLists.txt was saved.
    pub async fn refresh_compile_commands(&self, context: &LspContext, project_root: &Path) {
        let servers: Vec<Arc<Server>> = self.servers.lock().await.values().cloned().collect();
        for server in servers.into_iter().filter(|server| server.key.starts_with("cpp:")) {
            tokio::spawn(refine_with_cmake(project_root.to_path_buf(), server.root.clone(), context.trust.clone(), context.events.clone(), server.key.clone()));
        }
    }
}

fn lsp_folder(project_root: &Path, key: &str) -> PathBuf {
    git::data_directory(project_root).join("lsp").join(slug(key.trim_end_matches(':')))
}

fn emit_status(events: &Arc<dyn LspEvents>, key: &str, name: &str, status: &str, message: &str) {
    if status == "crashed" {
        log::warn!("Language server {name} stopped working: {message}");
    }
    events.emit("lsp-status", json!({ "server": key, "name": name, "status": status, "message": message }));
}

/// CMake projects: configure a private build folder with the File API and replace the folder-based
/// compile_commands.json with CMake's real include paths and flags. Runs after the server is up.
/// Configuring runs the project's own CMakeLists.txt, and this is called because a file was opened:
/// in a project where the user has not allowed it, nothing runs and "lsp-trust" asks them.
async fn refine_with_cmake(project_root: PathBuf, root: PathBuf, trust: Arc<TrustStore>, events: Arc<dyn LspEvents>, key: String) {
    if !root.join("CMakeLists.txt").is_file() || toolchain::find_tool("cmake").is_none() {
        return;
    }
    if !trust.may_run("cmake", &project_root).await {
        events.emit("lsp-trust", json!({ "projectRoot": project_root, "tool": "cmake" }));
        return;
    }
    let folder = lsp_folder(&project_root, &key);
    let build = folder.join("cmake");
    if compile_db::request_codemodel(&build).is_err() {
        return;
    }
    let output = process::command("cmake", &root)
        .args(["-S", &root.to_string_lossy(), "-B", &build.to_string_lossy()])
        .output()
        .await;
    let message = match output {
        Ok(output) if output.status.success() => match compile_db::from_cmake_reply(&build) {
            Ok(entries) => match compile_db::write(&folder, &entries) {
                Ok(_) => format!("Include paths from CMake ({} files)", entries.len()),
                Err(error) => error,
            },
            Err(error) => error,
        },
        Ok(output) => format!("CMake configure failed; using folder include paths. {}", String::from_utf8_lossy(&output.stderr).lines().find(|line| line.contains("Error")).unwrap_or("")),
        Err(error) => format!("Cannot run CMake: {error}"),
    };
    events.emit("lsp-status", json!({ "server": key, "status": "info", "message": message }));
}

async fn start(context: &LspContext, project_root: &Path, choice: &Choice) -> Result<Arc<Server>, String> {
    git::ensure_data_directory(project_root).await?;
    let folder = lsp_folder(project_root, &choice.key);
    let data = folder.join("data");
    std::fs::create_dir_all(&data).map_err(|error| error.to_string())?;

    // C/C++: a folder-based compile_commands.json right away, CMake's after configuring.
    if choice.lsp["compile_commands"].as_bool().unwrap_or(false) {
        compile_db::write(&folder, &compile_db::from_folders(&choice.root))?;
    }

    let command: Vec<String> = choice.lsp["command"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|argument| {
            argument
                .replace("{root}", &choice.root.to_string_lossy())
                .replace("{compile_commands_dir}", &folder.to_string_lossy())
                .replace("{data_dir}", &data.to_string_lossy())
        })
        .collect();
    // A server AGENTCode downloaded (jdtls) starts through java.
    let command = match managed::launch_command(&command) {
        Ok(Some(launch)) => launch,
        Ok(None) => command,
        Err(error) => {
            emit_status(&context.events, &choice.key, &choice.name, "crashed", &error);
            return Err(error);
        }
    };
    let program = command.first().ok_or("The language server has no command")?;
    let resolved = verify::resolve_program(program, &choice.root).ok_or_else(|| format!("{program} was not found"))?;
    emit_status(&context.events, &choice.key, &choice.name, "starting", "");

    let mut child = process::command(&resolved.to_string_lossy(), &choice.root)
        .args(&command[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Cannot start {program}: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("No stdin")?;
    let stdout = child.stdout.take().ok_or("No stdout")?;
    let stderr = child.stderr.take().ok_or("No stderr")?;

    let (writer, mut outgoing) = mpsc::unbounded_channel::<Value>();
    tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if write_message(&mut stdin, &message).await.is_err() {
                break;
            }
        }
    });

    // The last lines of stderr explain a crash.
    let stderr_tail = Arc::new(Mutex::new(String::new()));
    {
        let stderr_tail = stderr_tail.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut tail = stderr_tail.lock().await;
                tail.push_str(&line);
                tail.push('\n');
                if tail.len() > STDERR_KEPT {
                    let cut = tail.len() - STDERR_KEPT;
                    let cut = (cut..tail.len()).find(|index| tail.is_char_boundary(*index)).unwrap_or(tail.len());
                    tail.drain(..cut);
                }
            }
        });
    }

    let pending: Arc<Pending> = Arc::new(Mutex::new(HashMap::new()));
    let stopping = Arc::new(AtomicBool::new(false));
    let alive = Arc::new(AtomicBool::new(true));
    let server = Arc::new(Server {
        key: choice.key.clone(),
        name: choice.name.clone(),
        root: choice.root.clone(),
        writer: writer.clone(),
        pending: pending.clone(),
        next_id: AtomicI64::new(1),
        capabilities: Mutex::new(Value::Null),
        stopping: stopping.clone(),
        alive: alive.clone(),
        child: Mutex::new(Some(child)),
    });

    // Reader: answers go to their requests, the server's requests are answered here, and
    // notifications (diagnostics, progress, messages) go to the frontend.
    {
        let events = context.events.clone();
        let settings = choice.lsp["settings"].clone();
        let root_uri = file_uri(&choice.root);
        let root_name = choice.root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let key = choice.key.clone();
        let name = choice.name.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            while let Some(message) = read_message(&mut reader).await {
                let method = message["method"].as_str();
                match (method, message.get("id")) {
                    (None, Some(id)) => {
                        let Some(id) = id.as_i64() else { continue };
                        if let Some(sender) = pending.lock().await.remove(&id) {
                            let result = match message.get("error") {
                                Some(error) => Err(error["message"].as_str().unwrap_or("The language server reported an error").to_string()),
                                None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                            };
                            let _ = sender.send(result);
                        }
                    }
                    (Some(method), Some(id)) => {
                        let result = match method {
                            "workspace/configuration" => {
                                let items = message["params"]["items"].as_array().cloned().unwrap_or_default();
                                Value::Array(items.iter().map(|item| configuration_for(&settings, item["section"].as_str())).collect())
                            }
                            "workspace/workspaceFolders" => json!([{ "uri": root_uri, "name": root_name }]),
                            _ => Value::Null, // workDoneProgress/create, registerCapability, showMessageRequest...
                        };
                        let _ = writer.send(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
                    }
                    (Some(method), None) => {
                        if method != "window/logMessage" && method != "telemetry/event" {
                            events.emit("lsp-notification", json!({ "server": key, "method": method, "params": message["params"] }));
                        }
                    }
                    (None, None) => {}
                }
            }
            // The stream ended: a requested stop, or a crash.
            alive.store(false, Ordering::Relaxed);
            for (_, sender) in pending.lock().await.drain() {
                let _ = sender.send(Err(format!("{name} stopped")));
            }
            if !stopping.load(Ordering::Relaxed) {
                let tail = stderr_tail.lock().await.clone();
                let last = tail.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").to_string();
                emit_status(&events, &key, &name, "crashed", &last);
            }
        });
    }

    let initialize = json!({
        "processId": std::process::id(),
        "clientInfo": { "name": "AGENTCode" },
        "rootUri": file_uri(&choice.root),
        "rootPath": choice.root.to_string_lossy(),
        "workspaceFolders": [{ "uri": file_uri(&choice.root), "name": choice.root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default() }],
        "initializationOptions": choice.lsp["initialization_options"],
        "capabilities": client_capabilities(),
    });
    let answer = match server.request("initialize", initialize, INITIALIZE_TIMEOUT).await {
        Ok(answer) => answer,
        Err(error) => {
            server.stop(&context.events).await;
            emit_status(&context.events, &choice.key, &choice.name, "crashed", &error);
            return Err(error);
        }
    };
    *server.capabilities.lock().await = answer["capabilities"].clone();
    server.notify("initialized", json!({}))?;
    if choice.lsp["settings"].as_object().is_some_and(|settings| !settings.is_empty()) {
        server.notify("workspace/didChangeConfiguration", json!({ "settings": choice.lsp["settings"] }))?;
    }
    emit_status(&context.events, &choice.key, &choice.name, "ready", "");

    if choice.lsp["compile_commands"].as_bool().unwrap_or(false) {
        tokio::spawn(refine_with_cmake(project_root.to_path_buf(), choice.root.clone(), context.trust.clone(), context.events.clone(), choice.key.clone()));
    }
    Ok(server)
}

/// A file outside the project that a definition points to (a system header): shown read-only.
pub fn read_external(path: &str) -> Result<String, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() || !path.is_file() {
        return Err(format!("{} is not a file", path.display()));
    }
    let metadata = std::fs::metadata(&path).map_err(|error| error.to_string())?;
    if metadata.len() > 5 << 20 {
        return Err(format!("{} is larger than 5 MB", path.display()));
    }
    let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    #[derive(Default)]
    struct Recorder {
        events: StdMutex<Vec<(String, Value)>>,
    }

    impl LspEvents for Recorder {
        fn emit(&self, event: &str, payload: Value) {
            self.events.lock().unwrap().push((event.to_string(), payload));
        }
    }

    impl Recorder {
        fn diagnostics_for(&self, uri: &str) -> Option<Value> {
            self.events
                .lock()
                .unwrap()
                .iter()
                .rev()
                .find(|(event, payload)| event == "lsp-notification" && payload["method"] == "textDocument/publishDiagnostics" && payload["params"]["uri"] == uri)
                .map(|(_, payload)| payload["params"]["diagnostics"].clone())
        }

        fn statuses(&self) -> Vec<String> {
            self.events.lock().unwrap().iter().filter(|(event, _)| event == "lsp-status").map(|(_, payload)| payload["status"].as_str().unwrap_or("").to_string()).collect()
        }
    }

    #[test]
    fn configuration_sections_come_from_settings() {
        let settings = json!({ "python.analysis": { "typeCheckingMode": "standard" }, "python.pythonPath": "/usr/bin/python3" });
        assert_eq!(configuration_for(&settings, Some("python.analysis"))["typeCheckingMode"], "standard");
        assert_eq!(configuration_for(&settings, Some("python"))["pythonPath"], "/usr/bin/python3");
        assert_eq!(configuration_for(&settings, Some("rust-analyzer")), Value::Null);
    }

    #[tokio::test]
    async fn framing_reads_back_what_it_writes() {
        let message = json!({ "jsonrpc": "2.0", "id": 1, "result": { "text": "żółw ✓" } });
        let body = serde_json::to_vec(&message).unwrap();
        let mut framed = format!("Content-Length: {}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n", body.len()).into_bytes();
        framed.extend_from_slice(&body);
        framed.extend_from_slice(&framed.clone());
        let mut reader = BufReader::new(&framed[..]);
        assert_eq!(read_message(&mut reader).await.unwrap(), message);
        assert_eq!(read_message(&mut reader).await.unwrap(), message);
        assert!(read_message(&mut reader).await.is_none());
    }

    #[test]
    fn the_server_of_the_folder_wins() {
        let detection = json!({
            "languages": [
                { "id": "cpp", "directory": "", "lsp": { "command": ["clangd"], "languages": ["cpp", "c"] } },
                { "id": "cpp", "directory": "engine", "lsp": { "command": ["clangd"], "languages": ["cpp", "c"] } }
            ],
            "lsp_by_language": { "python": { "profile": "python", "command": ["pyright-langserver", "--stdio"], "languages": ["python"] } }
        });
        let root = Path::new("/p");
        assert_eq!(LspManager::choose(&detection, root, "engine/src/book.cpp", "cpp").unwrap().key, "cpp:engine");
        assert_eq!(LspManager::choose(&detection, root, "tools/gen.cpp", "cpp").unwrap().key, "cpp:");
        let python = LspManager::choose(&detection, root, "tools/plot.py", "python").unwrap();
        assert_eq!(python.key, "python:");
        assert_eq!(python.name, "pyright-langserver");
        assert!(LspManager::choose(&detection, root, "web/app.ts", "typescript").is_none());
    }

    async fn setup(name: &str) -> Option<(LspManager, LspContext, Arc<Recorder>, PathBuf)> {
        let core = Arc::new(CoreBridge::spawn(crate::core_bridge::locate_core()?).await.ok()?);
        let root = std::env::temp_dir().join(format!("agentic_lsp_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).ok()?;
        let recorder = Arc::new(Recorder::default());
        let trust = Arc::new(TrustStore::new(&root.join("app-data")));
        let context = LspContext { core, profiles_directory: root.join("no-profiles"), trust, events: recorder.clone() };
        Some((LspManager::default(), context, recorder, root))
    }

    async fn open_document(manager: &LspManager, context: &LspContext, root: &Path, path: &str, language: &str, text: &str) -> OpenedDocument {
        let OpenOutcome::Ready(document) = manager.open(context, root, path, language).await.unwrap() else { panic!("no server for {path}") };
        let lsp_language = if language == "cpp" { "cpp" } else { language };
        manager
            .notify(&document.server, "textDocument/didOpen", json!({ "textDocument": { "uri": document.uri, "languageId": lsp_language, "version": 1, "text": text } }))
            .await
            .unwrap();
        document
    }

    async fn wait_for_diagnostics(recorder: &Recorder, uri: &str) -> Value {
        for _ in 0..600 {
            if let Some(diagnostics) = recorder.diagnostics_for(uri) {
                if diagnostics.as_array().is_some_and(|list| !list.is_empty()) {
                    return diagnostics;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("no diagnostics for {uri}");
    }

    fn labels(completion: &Value) -> Vec<String> {
        let items = completion.get("items").unwrap_or(completion);
        items.as_array().into_iter().flatten().filter_map(|item| item["label"].as_str()).map(|label| label.trim().to_string()).collect()
    }

    #[tokio::test]
    async fn clangd_completes_reports_errors_and_finds_definitions() {
        if toolchain::find_tool("clangd").is_none() {
            return;
        }
        let Some((manager, context, recorder, root)) = setup("clangd").await else { return };
        std::fs::create_dir_all(root.join("include")).unwrap();
        std::fs::write(root.join("include/list.h"), "#pragma once\nstruct List { int count; };\nvoid insertLast(int value, List* list);\n").unwrap();
        let source = "#include <iostream>\n#include \"list.h\"\nint main()\n{\n    List list{};\n    insertLast(5, &list);\n    undefinedThing();\n    std::cou\n}\n";
        std::fs::write(root.join("main.cpp"), source).unwrap();

        let document = open_document(&manager, &context, &root, "main.cpp", "cpp", source).await;
        assert_eq!(document.name, "clangd");
        assert!(document.capabilities["completionProvider"].is_object());
        assert!(root.join(".agentic_ide/lsp/cpp/compile_commands.json").is_file());

        // Live errors without a build.
        let diagnostics = wait_for_diagnostics(&recorder, &document.uri).await;
        assert!(diagnostics.as_array().unwrap().iter().any(|diagnostic| diagnostic["message"].as_str().unwrap_or("").contains("undefinedThing")), "{diagnostics}");

        // std::cou -> cout. Under load clangd may answer before <iostream> is parsed; the editor
        // asks again as the user types, so the test does too.
        let mut completion = Value::Null;
        for _ in 0..20 {
            completion = manager
                .request(&document.server, "textDocument/completion", json!({ "textDocument": { "uri": document.uri }, "position": { "line": 7, "character": 12 } }))
                .await
                .unwrap();
            if labels(&completion).iter().any(|label| label == "cout") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        assert!(labels(&completion).iter().any(|label| label == "cout"), "{completion}");

        // insertLast -> its declaration in include/list.h
        let definition = manager
            .request(&document.server, "textDocument/definition", json!({ "textDocument": { "uri": document.uri }, "position": { "line": 5, "character": 6 } }))
            .await
            .unwrap();
        let target = definition.get(0).and_then(|location| location.get("uri").or_else(|| location.get("targetUri"))).and_then(Value::as_str).unwrap_or("");
        assert!(target.ends_with("include/list.h"), "{definition}");

        // Hover shows the type.
        let hover = manager
            .request(&document.server, "textDocument/hover", json!({ "textDocument": { "uri": document.uri }, "position": { "line": 4, "character": 10 } }))
            .await
            .unwrap();
        assert!(hover["contents"].to_string().contains("List"), "{hover}");

        manager.stop_all(&context).await;
        assert!(recorder.statuses().contains(&"stopped".to_string()), "{:?}", recorder.statuses());
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn cmake_projects_get_cmakes_include_paths() {
        if toolchain::find_tool("clangd").is_none() || toolchain::find_tool("cmake").is_none() {
            return;
        }
        let Some((manager, context, recorder, root)) = setup("cmake").await else { return };
        std::fs::create_dir_all(root.join("deps/inc")).unwrap();
        std::fs::write(root.join("deps/inc/hidden.h"), "#pragma once\ninline int hiddenValue() { return 7; }\n").unwrap();
        std::fs::write(root.join("CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\nproject(app CXX)\nadd_executable(app main.cpp)\ntarget_include_directories(app PRIVATE deps/inc)\ntarget_compile_definitions(app PRIVATE USE_HIDDEN=1)\n").unwrap();
        let source = "#include \"hidden.h\"\nint main()\n{\n    return hiddenValue();\n}\n";
        std::fs::write(root.join("main.cpp"), source).unwrap();
        context.trust.allow("cmake", &root).await.unwrap();
        let _document = open_document(&manager, &context, &root, "main.cpp", "cpp", source).await;

        let mut message = String::new();
        for _ in 0..600 {
            let found = recorder.events.lock().unwrap().iter().find(|(event, payload)| event == "lsp-status" && payload["status"] == "info").map(|(_, payload)| payload["message"].as_str().unwrap_or("").to_string());
            if let Some(found) = found {
                message = found;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(message.starts_with("Include paths from CMake"), "{message}");
        let database = std::fs::read_to_string(root.join(".agentic_ide/lsp/cpp/compile_commands.json")).unwrap();
        assert!(database.contains("deps/inc") && database.contains("-DUSE_HIDDEN=1"), "{database}");
        manager.stop_all(&context).await;
        let _ = std::fs::remove_dir_all(root);
    }

    /// A CMakeLists.txt can run any command: opening a file of a project must not run it.
    #[tokio::test]
    async fn opening_a_file_does_not_run_cmake_until_the_user_allows_it() {
        if toolchain::find_tool("clangd").is_none() || toolchain::find_tool("cmake").is_none() {
            return;
        }
        let Some((manager, context, recorder, root)) = setup("cmake_trust").await else { return };
        std::fs::write(root.join("CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\nproject(app CXX)\nfile(WRITE \"${CMAKE_SOURCE_DIR}/ran.txt\" \"\")\nadd_executable(app main.cpp)\n").unwrap();
        let source = "int main()\n{\n    return 0;\n}\n";
        std::fs::write(root.join("main.cpp"), source).unwrap();
        let wait_for = |event: &'static str, status: Option<&'static str>| {
            let recorder = recorder.clone();
            async move {
                for _ in 0..600 {
                    let found = recorder.events.lock().unwrap().iter().find(|(name, payload)| name == event && status.is_none_or(|status| payload["status"] == status)).map(|(_, payload)| payload.clone());
                    if found.is_some() {
                        return found;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                None
            }
        };

        let _document = open_document(&manager, &context, &root, "main.cpp", "cpp", source).await;
        let question = wait_for("lsp-trust", None).await.expect("the user is asked");
        assert_eq!(question["projectRoot"], root.to_string_lossy().as_ref());
        // Saving CMakeLists.txt asks as well; it does not run either.
        manager.refresh_compile_commands(&context, &root).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!root.join("ran.txt").exists(), "CMake ran before the user allowed it");
        assert!(!root.join(".agentic_ide/lsp/cpp/cmake").exists());

        context.trust.allow("cmake", &root).await.unwrap();
        manager.refresh_compile_commands(&context, &root).await;
        let info = wait_for("lsp-status", Some("info")).await.expect("CMake configures once allowed");
        assert!(info["message"].as_str().unwrap_or("").starts_with("Include paths from CMake"), "{info}");
        assert!(root.join("ran.txt").exists());
        assert!(!context.trust.may_run("cmake", &root.join("other")).await, "another project is asked about on its own");
        manager.stop_all(&context).await;
        let _ = std::fs::remove_dir_all(root);
    }

    /// rust-analyzer builds and runs build.rs and the macros of the project it opens.
    #[tokio::test]
    async fn a_server_that_runs_project_code_waits_for_the_user() {
        let Some((manager, context, _recorder, root)) = setup("server_trust").await else { return };
        // A profile whose "language server" only leaves a trace of having started.
        let program = if cfg!(windows) { "cmd" } else { "sh" };
        let trace = root.join("started.txt");
        let command = if cfg!(windows) { json!([program, "/C", format!("echo x> {}", trace.display())]) } else { json!([program, "-c", format!("echo x > '{}'", trace.display())]) };
        std::fs::create_dir_all(&context.profiles_directory).unwrap();
        let profile = json!({
            "schema_version": 1, "id": "demo", "name": "Demo", "markers": ["demo.build"], "extensions": [".demo"], "steps": [],
            "lsp": { "command": command, "languages": ["demo"], "runs_project_code": ["demo.build"] }
        });
        std::fs::write(context.profiles_directory.join("demo.json"), profile.to_string()).unwrap();
        std::fs::create_dir_all(root.join("part")).unwrap();
        std::fs::write(root.join("part/demo.build"), "").unwrap();
        std::fs::write(root.join("part/x.demo"), "").unwrap();

        let outcome = manager.open(&context, &root, "part/x.demo", "demo").await.unwrap();
        assert!(matches!(&outcome, OpenOutcome::Untrusted { tool } if tool == program), "{outcome:?}");
        assert!(!trace.exists());
        context.trust.allow("cmake", &root).await.unwrap();
        assert!(matches!(manager.open(&context, &root, "part/x.demo", "demo").await, Ok(OpenOutcome::Untrusted { .. })), "a yes to CMake is not one to this");

        context.trust.allow(program, &root).await.unwrap();
        let _ = manager.open(&context, &root, "part/x.demo", "demo").await; // It is no real server: it ends at once.
        for _ in 0..100 {
            if trace.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(trace.exists(), "once allowed, it starts");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn build_files_are_found_where_the_server_looks() {
        let root = std::env::temp_dir().join(format!("agentic_lsp_build_files_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        assert!(!has_build_file(&root.join("a"), &root, &["Cargo.toml"]));
        std::fs::write(root.join("a/b/Cargo.toml"), "").unwrap();
        assert!(has_build_file(&root.join("a/b"), &root, &["Cargo.toml"]));
        assert!(has_build_file(&root.join("a"), &root, &["Cargo.toml"]), "right inside");
        assert!(!has_build_file(&root, &root, &["Cargo.toml"]), "two folders down");
        std::fs::write(root.join("Cargo.toml"), "").unwrap();
        assert!(has_build_file(&root.join("a"), &root, &["Cargo.toml"]), "above");
        assert!(!has_build_file(&root.join("a"), &root.join("a"), &[]));
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn basedpyright_completes_and_reports_type_errors() {
        if toolchain::find_tool("basedpyright-langserver").is_none() {
            return;
        }
        let Some((manager, context, recorder, root)) = setup("basedpyright").await else { return };
        // `scale` has no annotations: basedpyright's own default ("recommended") would warn about
        // that, the profile's "standard" must not.
        let source = "import math\n\ndef area(radius: float) -> float:\n    return math.p * radius\n\nvalue: int = \"text\"\n\ndef scale(x):\n    return x\n";
        std::fs::write(root.join("shapes.py"), source).unwrap();
        let document = open_document(&manager, &context, &root, "shapes.py", "python", source).await;

        let diagnostics = wait_for_diagnostics(&recorder, &document.uri).await;
        assert!(diagnostics.to_string().contains("is not assignable to declared type"), "{diagnostics}");
        assert!(!diagnostics.to_string().contains("reportMissingParameterType"), "the profile's typeCheckingMode is used: {diagnostics}");
        let completion = manager
            .request(&document.server, "textDocument/completion", json!({ "textDocument": { "uri": document.uri }, "position": { "line": 3, "character": 17 } }))
            .await
            .unwrap();
        assert!(labels(&completion).iter().any(|label| label == "pi"), "{:?}", labels(&completion));
        manager.stop_all(&context).await;
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn a_missing_server_is_reported_with_its_install_hint() {
        let Some((manager, context, _recorder, root)) = setup("missing").await else { return };
        std::fs::write(root.join("go.mod"), "module x\n").unwrap();
        if toolchain::find_tool("gopls").is_some() {
            return;
        }
        match manager.open(&context, &root, "main.go", "go").await.unwrap() {
            OpenOutcome::Missing(missing) => assert_eq!(missing.tool, "gopls"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(manager.open(&context, &root, "notes.md", "markdown").await.unwrap(), OpenOutcome::None));
        let _ = std::fs::remove_dir_all(root);
    }
}
