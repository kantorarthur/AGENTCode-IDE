//! The debugger: one session at a time, through the Debug Adapter Protocol (DAP).
//!
//! The program is built the way Run builds it (run.rs), then a debug adapter starts it:
//! - lldb-dap for C, C++ and Rust (LLVM);
//! - GDB 14 or newer (`gdb -i=dap`) when lldb-dap is missing;
//! - debugpy for Python;
//! - delve (`dlv dap`, over TCP) for Go.
//!
//! The program's output and input use the Output panel, as with Run: adapters that can start the
//! program themselves through the client (runInTerminal: lldb-dap, debugpy) get it started here with
//! pipes; GDB reads its input from a named pipe on Linux and macOS. Everything else (stopped,
//! continued, breakpoints, the debug console) goes to the frontend as "debug-event" events, and
//! the frontend asks for threads, stacks and variables with plain DAP requests.

use crate::run::RunEvents;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, Mutex};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// delve builds the program during launch.
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(300);
const INITIALIZED_TIMEOUT: Duration = Duration::from_secs(30);

/// What to debug, once Run's build succeeded: the profile's "debug" section with its
/// placeholders filled in.
#[derive(Clone, Debug)]
pub struct DebugTarget {
    /// The Output panel's run: program output and the exit go there.
    pub run_id: u64,
    pub project_root: PathBuf,
    pub adapters: Vec<String>,
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: HashMap<String, String>,
    pub launch: Value,
}

/// How a session started.
pub enum Started {
    Session,
    /// None of the profile's debuggers is installed: the first one, with how to install it.
    Missing { tool: String, hint: String, installable: bool },
}

/// Where the program's input goes.
enum Input {
    None,
    /// The process started for runInTerminal, or delve (its program shares its input).
    Stdin(ChildStdin),
    /// A thread that writes into GDB's named pipe once the program opens it.
    Fifo(std::sync::mpsc::Sender<Option<String>>),
}

type Pending = HashMap<i64, oneshot::Sender<Result<Value, String>>>;

struct Session {
    id: u64,
    run_id: u64,
    adapter: String,
    root: PathBuf,
    /// `root` through no symbolic link: a compiler can write either into the program.
    real_root: PathBuf,
    writer: mpsc::UnboundedSender<Value>,
    pending: Mutex<Pending>,
    next_seq: AtomicI64,
    adapter_process: Mutex<Option<Child>>,
    program: Mutex<Option<Child>>,
    input: Mutex<Input>,
    fifo: Option<PathBuf>,
    events: Arc<dyn RunEvents>,
    ended: AtomicBool,
    /// Stop was asked for: the session ends as "stopped", whatever the adapter reports.
    stopping: AtomicBool,
    exit_code: Mutex<Option<i64>>,
    /// For the run time shown with the exit code.
    started: std::time::Instant,
    initialized: Mutex<Option<oneshot::Sender<()>>>,
}

#[derive(Default)]
pub struct DebugManager {
    session: Mutex<Option<Arc<Session>>>,
    next_id: AtomicU64,
}

/// One adapter, ready to start.
struct AdapterPlan {
    name: String,
    command: Vec<String>,
    /// delve listens on TCP and prints the address.
    tcp: bool,
    launch: Value,
    /// GDB on Linux and macOS: the folder of the named pipes its program uses (in, out, err).
    fifo: Option<PathBuf>,
    /// GDB loads the program during launch, and places breakpoints only after that.
    launch_first: bool,
}

// ---------------------------------------------------------------------------------------------
// Adapters

/// "GNU gdb (Ubuntu 15.1-1ubuntu1~24.04.1) 15.1" -> 15.
fn gdb_major(version: &str) -> Option<u32> {
    let line = version.lines().next()?;
    let last = line.split_whitespace().last()?;
    last.split('.').next()?.parse().ok()
}

async fn output_of(program: &Path, arguments: &[&str]) -> Option<std::process::Output> {
    let mut command = crate::process::command(&program.to_string_lossy(), &std::env::temp_dir());
    command.args(arguments);
    tokio::time::timeout(Duration::from_secs(10), command.output()).await.ok()?.ok()
}

/// The Python that runs the program: the user's, whose packages the program imports.
async fn user_python() -> Option<PathBuf> {
    for name in ["python3", "python", "py"] {
        if let Some(python) = crate::toolchain::find_tool(name) {
            if output_of(&python, &["--version"]).await.is_some_and(|output| output.status.success()) {
                return Some(python);
            }
        }
    }
    None
}

/// The first of the profile's debuggers that is installed, with its launch request.
async fn plan_adapter(target: &DebugTarget) -> Result<Result<AdapterPlan, (String, String, bool)>, String> {
    let env_object: serde_json::Map<String, Value> = target.env.iter().map(|(key, value)| (key.clone(), Value::String(value.clone()))).collect();
    for name in &target.adapters {
        match name.as_str() {
            "lldb-dap" => {
                let Some(path) = crate::toolchain::find_tool("lldb-dap") else { continue };
                let program = crate::verify::resolve_program(&target.program, &target.cwd).ok_or_else(|| format!("The program to debug was not found: {}", target.program))?;
                let env: Vec<String> = target.env.iter().map(|(key, value)| format!("{key}={value}")).collect();
                // runInTerminal (the program started here, with the Output panel's input) needs
                // POSIX; on Windows lldb-dap starts it and only its output reaches the panel.
                let launch = json!({ "program": program, "args": target.args, "cwd": target.cwd, "env": env, "runInTerminal": cfg!(unix) });
                return Ok(Ok(AdapterPlan {
                    name: name.clone(),
                    command: vec![path.to_string_lossy().into_owned()],
                    tcp: false,
                    launch,
                    fifo: None,
                    launch_first: false,
                }));
            }
            "gdb" => {
                let Some(path) = crate::toolchain::find_tool("gdb") else { continue };
                let version = output_of(&path, &["--version"]).await.map(|output| String::from_utf8_lossy(&output.stdout).into_owned()).unwrap_or_default();
                if gdb_major(&version).is_none_or(|major| major < 14) {
                    continue;
                }
                let program = crate::verify::resolve_program(&target.program, &target.cwd).ok_or_else(|| format!("The program to debug was not found: {}", target.program))?;
                let mut command = vec![path.to_string_lossy().into_owned(), "-q".to_string()];
                let mut fifo = None;
                if cfg!(unix) {
                    // The program would otherwise read GDB's own input, which carries the protocol,
                    // and its output would reach the Output panel only line by line (a prompt
                    // without a newline would stay hidden): it uses named pipes instead.
                    // Its own folder, also when several sessions run at once (the tests do).
                    static FOLDERS: AtomicU64 = AtomicU64::new(0);
                    let folder = std::env::temp_dir().join(format!("agentic-debug-{}-{}", std::process::id(), FOLDERS.fetch_add(1, Ordering::Relaxed)));
                    let _ = std::fs::remove_dir_all(&folder);
                    let made = std::fs::create_dir_all(&folder).is_ok()
                        && std::process::Command::new("mkfifo").args(["in", "out", "err"]).current_dir(&folder).status().is_ok_and(|status| status.success());
                    let quoted = folder.to_string_lossy().into_owned();
                    if made && !quoted.contains(['"', '\'', '$', '`', '\\']) {
                        command.push("-iex".to_string());
                        command.push(format!("set exec-wrapper sh -c 'exec \"$0\" \"$@\" < \"{quoted}/in\" > \"{quoted}/out\" 2> \"{quoted}/err\"'"));
                        fifo = Some(folder);
                    }
                } else {
                    // Windows: the program gets a console window of its own, for its input.
                    command.push("-iex".to_string());
                    command.push("set new-console on".to_string());
                }
                command.push("-i=dap".to_string());
                return Ok(Ok(AdapterPlan {
                    name: name.clone(),
                    command,
                    tcp: false,
                    launch: json!({ "program": program, "args": target.args, "cwd": target.cwd, "env": env_object }),
                    fifo,
                    launch_first: true,
                }));
            }
            "debugpy" => {
                // The user's Python when it has debugpy, otherwise AGENTCode's own copy, which
                // still runs the program with the user's Python.
                let Some(adapter_python) = crate::toolchain::find_tool("debugpy") else { continue };
                let python = user_python().await.unwrap_or_else(|| adapter_python.clone());
                return Ok(Ok(AdapterPlan {
                    name: name.clone(),
                    command: vec![adapter_python.to_string_lossy().into_owned(), "-m".to_string(), "debugpy.adapter".to_string()],
                    tcp: false,
                    launch: json!({
                        "program": target.program,
                        "args": target.args,
                        "cwd": target.cwd,
                        "env": env_object,
                        "python": python,
                        "console": "integratedTerminal",
                        "justMyCode": true,
                    }),
                    fifo: None,
                    launch_first: false,
                }));
            }
            "dlv" => {
                let Some(path) = crate::toolchain::find_tool("dlv") else { continue };
                return Ok(Ok(AdapterPlan {
                    name: name.clone(),
                    command: vec![path.to_string_lossy().into_owned(), "dap".to_string(), "--listen=127.0.0.1:0".to_string()],
                    tcp: true,
                    launch: json!({ "mode": "debug", "program": target.program, "args": target.args, "cwd": target.cwd, "env": env_object }),
                    fifo: None,
                    launch_first: false,
                }));
            }
            _ => {}
        }
    }
    let first = target.adapters.first().cloned().unwrap_or_default();
    let mut hint = crate::toolchain::install_hint(&first);
    if target.adapters.iter().any(|adapter| adapter == "gdb") && first != "gdb" {
        hint.push_str(&format!(" (or GDB 14 or newer: {})", crate::toolchain::install_hint("gdb")));
    }
    Ok(Err((first.clone(), hint, crate::toolchain::can_install(&first))))
}

// ---------------------------------------------------------------------------------------------
// Messages

/// One DAP message: a Content-Length header, a blank line, then JSON.
async fn read_message<R: AsyncRead + Unpin>(reader: &mut BufReader<R>) -> Option<Value> {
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
        if let Some(value) = line.split_once(':').filter(|(name, _)| name.eq_ignore_ascii_case("content-length")).map(|(_, value)| value.trim()) {
            length = value.parse::<usize>().ok();
        }
    }
    let mut body = vec![0u8; length?];
    reader.read_exact(&mut body).await.ok()?;
    serde_json::from_slice(&body).ok()
}

async fn write_message<W: AsyncWrite + Unpin>(writer: &mut W, message: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(message)?;
    writer.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes()).await?;
    writer.write_all(&body).await?;
    writer.flush().await
}

impl Session {
    fn emit(&self, event: &str, mut payload: Value) {
        payload["sessionId"] = json!(self.id);
        self.events.emit(event, payload);
    }

    /// Program output in the Output panel, under the build's run.
    fn output(&self, stream: &str, text: &str) {
        self.events.emit("run-output", json!({ "runId": self.run_id, "stream": stream, "text": text }));
    }

    fn send(&self, mut message: Value) {
        message["seq"] = json!(self.next_seq.fetch_add(1, Ordering::Relaxed));
        let _ = self.writer.send(message);
    }

    async fn request(&self, command: &str, arguments: Value, timeout: Duration) -> Result<Value, String> {
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.insert(seq, sender);
        let _ = self.writer.send(json!({ "seq": seq, "type": "request", "command": command, "arguments": arguments }));
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("The debugger stopped".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&seq);
                Err(format!("The debugger did not answer {command}"))
            }
        }
    }

    async fn handle(self: &Arc<Self>, message: Value) {
        match message["type"].as_str() {
            Some("response") => {
                let seq = message["request_seq"].as_i64().unwrap_or(-1);
                if let Some(sender) = self.pending.lock().await.remove(&seq) {
                    let result = if message["success"].as_bool().unwrap_or(false) {
                        Ok(message["body"].clone())
                    } else {
                        let detail = message["body"]["error"]["format"].as_str().or_else(|| message["message"].as_str()).unwrap_or("failed");
                        Err(detail.to_string())
                    };
                    let _ = sender.send(result);
                }
            }
            Some("event") => self.handle_event(&message).await,
            Some("request") => self.handle_reverse_request(&message).await,
            _ => {}
        }
    }

    async fn handle_event(self: &Arc<Self>, message: &Value) {
        let event = message["event"].as_str().unwrap_or("");
        let body = message["body"].clone();
        match event {
            "initialized" => {
                if let Some(sender) = self.initialized.lock().await.take() {
                    let _ = sender.send(());
                }
            }
            "output" => {
                let text = body["output"].as_str().unwrap_or("");
                match body["category"].as_str().unwrap_or("console") {
                    "stdout" => self.output("stdout", text),
                    "stderr" => self.output("stderr", text),
                    "telemetry" => {}
                    category => self.emit("debug-event", json!({ "event": "output", "body": { "category": category, "output": text } })),
                }
            }
            "exited" => {
                *self.exit_code.lock().await = body["exitCode"].as_i64();
            }
            "terminated" => {
                let session = self.clone();
                tokio::spawn(async move { session.end("exited").await });
            }
            "module" | "loadedSource" | "process" | "capabilities" | "progressStart" | "progressUpdate" | "progressEnd" => {}
            _ => self.emit("debug-event", json!({ "event": event, "body": body })),
        }
    }

    /// Requests from the adapter to the IDE: start the program (runInTerminal).
    async fn handle_reverse_request(self: &Arc<Self>, message: &Value) {
        let command = message["command"].as_str().unwrap_or("");
        let seq = message["seq"].clone();
        if command != "runInTerminal" {
            self.send(json!({ "type": "response", "request_seq": seq, "command": command, "success": false, "message": format!("{command} is not supported") }));
            return;
        }
        let arguments = &message["arguments"];
        let argv: Vec<String> = arguments["args"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let cwd = arguments["cwd"].as_str().map(PathBuf::from).unwrap_or_else(|| self.root.clone());
        let Some(program) = argv.first() else {
            self.send(json!({ "type": "response", "request_seq": seq, "command": command, "success": false, "message": "Nothing to start" }));
            return;
        };
        let mut process = Command::new(program);
        process.args(&argv[1..]).current_dir(&cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        for (key, value) in arguments["env"].as_object().into_iter().flatten() {
            match value.as_str() {
                Some(value) => {
                    process.env(key, value);
                }
                None => {
                    process.env_remove(key);
                }
            }
        }
        #[cfg(windows)]
        process.creation_flags(0x0800_0000);
        #[cfg(unix)]
        process.process_group(0);
        match process.spawn() {
            Ok(mut child) => {
                let pid = child.id();
                if let Some(stdin) = child.stdin.take() {
                    *self.input.lock().await = Input::Stdin(stdin);
                }
                self.forward(child.stdout.take(), "stdout");
                self.forward(child.stderr.take(), "stderr");
                *self.program.lock().await = Some(child);
                self.send(json!({ "type": "response", "request_seq": seq, "command": command, "success": true, "body": { "processId": pid } }));
            }
            Err(error) => {
                self.send(json!({ "type": "response", "request_seq": seq, "command": command, "success": false, "message": format!("Cannot start the program: {error}") }));
            }
        }
    }

    /// Streams a process's output into the Output panel.
    fn forward<R: AsyncRead + Unpin + Send + 'static>(self: &Arc<Self>, stream: Option<R>, name: &'static str) {
        let Some(mut stream) = stream else { return };
        let session = self.clone();
        tokio::spawn(async move {
            let mut buffer = vec![0u8; 8192];
            let mut pending = Vec::new();
            loop {
                let read = match stream.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                pending.extend_from_slice(&buffer[..read]);
                let valid = complete_utf8(&pending);
                let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                if !text.is_empty() {
                    session.output(name, &text);
                }
            }
        });
    }

    /// Ends the session once: the program and the adapter are stopped, and the Output panel and the
    /// Debug tab learn how it ended.
    async fn end(self: &Arc<Self>, phase: &str) {
        self.finish(phase, true).await;
    }

    /// `report_exit` is false when the session never started: Run reports that failure itself.
    async fn finish(self: &Arc<Self>, phase: &str, report_exit: bool) {
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        let phase = if self.stopping.load(Ordering::SeqCst) { "stopped" } else { phase };
        if let Input::Fifo(sender) = std::mem::replace(&mut *self.input.lock().await, Input::None) {
            let _ = sender.send(None);
        }
        if let Some(folder) = &self.fifo {
            // Threads still waiting for the program to open a pipe are released, then the pipes go.
            let _ = std::fs::OpenOptions::new().read(true).custom_flags_nonblock().open(folder.join("in"));
            for name in ["out", "err"] {
                let _ = std::fs::OpenOptions::new().write(true).custom_flags_nonblock().open(folder.join(name));
            }
            let _ = std::fs::remove_dir_all(folder);
        }
        if let Some(mut program) = self.program.lock().await.take() {
            crate::run::kill_tree(&mut program);
        }
        if let Some(mut adapter) = self.adapter_process.lock().await.take() {
            crate::run::kill_tree(&mut adapter);
        }
        for (_, sender) in self.pending.lock().await.drain() {
            let _ = sender.send(Err("The debugger stopped".to_string()));
        }
        if report_exit {
            let code = *self.exit_code.lock().await;
            let elapsed = self.started.elapsed().as_millis() as u64;
            self.events.emit("run-exit", json!({ "runId": self.run_id, "phase": phase, "code": code, "durationMs": elapsed }));
        }
        self.emit("debug-status", json!({ "state": "ended", "adapter": self.adapter }));
    }
}

/// Opening a FIFO without waiting for the other side (Unix); elsewhere a plain open.
trait NonBlocking {
    fn custom_flags_nonblock(&mut self) -> &mut Self;
}

impl NonBlocking for std::fs::OpenOptions {
    fn custom_flags_nonblock(&mut self) -> &mut Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            self.custom_flags(0o4000); // O_NONBLOCK
        }
        self
    }
}

/// Streams the program's output pipe into the Output panel; opening it waits for the program.
fn fifo_reader(session: Arc<Session>, path: PathBuf, stream: &'static str) {
    std::thread::spawn(move || {
        use std::io::Read;
        let Ok(mut file) = std::fs::File::open(&path) else { return };
        let mut buffer = vec![0u8; 8192];
        let mut pending = Vec::new();
        loop {
            let read = match file.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => read,
            };
            pending.extend_from_slice(&buffer[..read]);
            let valid = complete_utf8(&pending);
            let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
            pending.drain(..valid);
            if !text.is_empty() {
                session.output(stream, &text);
            }
        }
    });
}

/// How much of `bytes` is whole UTF-8 characters: a character split between reads waits for the rest.
fn complete_utf8(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => bytes.len(),
    }
}

/// Writes input lines into GDB's named pipe; opening it waits until the program opens it too.
fn fifo_writer(path: PathBuf) -> std::sync::mpsc::Sender<Option<String>> {
    let (sender, receiver) = std::sync::mpsc::channel::<Option<String>>();
    std::thread::spawn(move || {
        use std::io::Write;
        let Ok(mut file) = std::fs::OpenOptions::new().write(true).open(&path) else { return };
        while let Ok(Some(line)) = receiver.recv() {
            if file.write_all(line.as_bytes()).and_then(|_| file.flush()).is_err() {
                return;
            }
        }
    });
    sender
}

impl DebugManager {
    /// Starts debugging `target` with `breakpoints` (absolute path -> DAP source breakpoints).
    pub async fn start(&self, events: Arc<dyn RunEvents>, target: DebugTarget, breakpoints: HashMap<String, Vec<Value>>) -> Result<Started, String> {
        self.stop().await;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let plan = match plan_adapter(&target).await? {
            Ok(plan) => plan,
            Err((tool, hint, installable)) => return Ok(Started::Missing { tool, hint, installable }),
        };

        let mut command = Command::new(&plan.command[0]);
        command.args(&plan.command[1..]).current_dir(&target.cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn().map_err(|error| format!("Cannot start {}: {error}", plan.name))?;

        // The protocol runs over the adapter's input and output, or over TCP for delve.
        let (reader, writer): (Box<dyn AsyncRead + Unpin + Send>, Box<dyn AsyncWrite + Unpin + Send>) = if plan.tcp {
            let mut stdout = BufReader::new(child.stdout.take().ok_or("No output from the debugger")?);
            let address = tokio::time::timeout(Duration::from_secs(20), async {
                let mut line = String::new();
                while stdout.read_line(&mut line).await.ok()? > 0 {
                    if let Some(address) = line.split("listening at:").nth(1) {
                        return Some(address.trim().to_string());
                    }
                    line.clear();
                }
                None
            })
            .await
            .ok()
            .flatten()
            .ok_or_else(|| format!("{} did not say where it listens", plan.name))?;
            let stream = tokio::net::TcpStream::connect(&address).await.map_err(|error| format!("Cannot connect to {}: {error}", plan.name))?;
            let (read_half, write_half) = stream.into_split();
            // The program shares delve's output and input.
            let session_output = stdout.into_inner();
            child.stdout = Some(session_output);
            (Box::new(read_half), Box::new(write_half))
        } else {
            (Box::new(child.stdout.take().ok_or("No output from the debugger")?), Box::new(child.stdin.take().ok_or("No input to the debugger")?))
        };

        let (outgoing, mut outgoing_receiver) = mpsc::unbounded_channel::<Value>();
        let (initialized_sender, initialized_receiver) = oneshot::channel();
        let input = match (&plan.fifo, plan.tcp) {
            (Some(folder), _) => Input::Fifo(fifo_writer(folder.join("in"))),
            (None, true) => child.stdin.take().map(Input::Stdin).unwrap_or(Input::None),
            _ => Input::None,
        };
        let session = Arc::new(Session {
            id,
            run_id: target.run_id,
            adapter: plan.name.clone(),
            root: target.project_root.clone(),
            real_root: real_path(&target.project_root),
            writer: outgoing,
            pending: Mutex::new(HashMap::new()),
            next_seq: AtomicI64::new(1),
            adapter_process: Mutex::new(None),
            program: Mutex::new(None),
            input: Mutex::new(input),
            fifo: plan.fifo.clone(),
            events,
            ended: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            exit_code: Mutex::new(None),
            started: std::time::Instant::now(),
            initialized: Mutex::new(Some(initialized_sender)),
        });
        if let Some(folder) = &plan.fifo {
            fifo_reader(session.clone(), folder.join("out"), "stdout");
            fifo_reader(session.clone(), folder.join("err"), "stderr");
        }
        // delve's own output is the program's; the others' is their log.
        if plan.tcp {
            session.forward(child.stdout.take(), "stdout");
            session.forward(child.stderr.take(), "stderr");
        } else if let Some(stderr) = child.stderr.take() {
            let session = session.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    session.emit("debug-event", json!({ "event": "output", "body": { "category": "console", "output": format!("{line}\n") } }));
                }
            });
        }
        *session.adapter_process.lock().await = Some(child);

        let mut writer = writer;
        tokio::spawn(async move {
            while let Some(message) = outgoing_receiver.recv().await {
                if write_message(&mut writer, &message).await.is_err() {
                    break;
                }
            }
        });
        {
            let session = session.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(reader);
                while let Some(message) = read_message(&mut reader).await {
                    session.handle(message).await;
                }
                // The adapter went away.
                session.end("exited").await;
            });
        }
        *self.session.lock().await = Some(session.clone());

        match configure(&session, &plan, &target, breakpoints, initialized_receiver).await {
            Ok(()) => {
                session.emit("debug-status", json!({ "state": "running", "adapter": plan.name }));
                Ok(Started::Session)
            }
            Err(error) => {
                session.finish("error", false).await;
                *self.session.lock().await = None;
                Err(error)
            }
        }
    }

    async fn current(&self) -> Option<Arc<Session>> {
        self.session.lock().await.clone().filter(|session| !session.ended.load(Ordering::SeqCst))
    }

    /// True while a session runs: Stop and the input line belong to it.
    pub async fn active(&self) -> bool {
        self.current().await.is_some()
    }

    /// A DAP request of the frontend (threads, stackTrace, variables, next...); returns its body.
    pub async fn request(&self, command: &str, arguments: Value) -> Result<Value, String> {
        let session = self.current().await.ok_or("Nothing is being debugged")?;
        let result = session.request(command, arguments, REQUEST_TIMEOUT).await;
        // The program went on and ended before the debugger answered: that is what was asked for.
        let goes_on = matches!(command, "continue" | "next" | "stepIn" | "stepOut");
        if result.is_err() && goes_on && session.ended.load(Ordering::SeqCst) {
            return Ok(Value::Null);
        }
        if command == "stackTrace" {
            return result.map(|body| frames_in_project_terms(body, &session.root, &session.real_root));
        }
        result
    }

    /// Breakpoints of one file changed while debugging.
    pub async fn set_breakpoints(&self, path: &str, breakpoints: Vec<Value>) -> Result<Value, String> {
        let session = self.current().await.ok_or("Nothing is being debugged")?;
        set_file_breakpoints(&session, path, &Value::from(breakpoints)).await
    }

    /// A line typed in the Output panel, for the program. False when the debugger cannot pass it on.
    pub async fn send_input(&self, text: String) -> bool {
        let Some(session) = self.current().await else { return false };
        let mut input = session.input.lock().await;
        match &mut *input {
            Input::Stdin(stdin) => stdin.write_all(text.as_bytes()).await.is_ok() && stdin.flush().await.is_ok(),
            Input::Fifo(sender) => sender.send(Some(text)).is_ok(),
            Input::None => {
                drop(input);
                session.output("info", &format!("{} cannot pass input to the program here.\n", session.adapter));
                false
            }
        }
    }

    /// End of input (Ctrl+D).
    pub async fn close_input(&self) -> bool {
        let Some(session) = self.current().await else { return false };
        let previous = std::mem::replace(&mut *session.input.lock().await, Input::None);
        match previous {
            Input::Stdin(mut stdin) => stdin.shutdown().await.is_ok(),
            Input::Fifo(sender) => sender.send(None).is_ok(),
            Input::None => false,
        }
    }

    /// Ends the session: the debugger is asked to stop the program, then both are stopped.
    pub async fn stop(&self) -> bool {
        let Some(session) = self.session.lock().await.take() else { return false };
        session.stopping.store(true, Ordering::SeqCst);
        if !session.ended.load(Ordering::SeqCst) {
            let _ = session.request("disconnect", json!({ "terminateDebuggee": true }), Duration::from_secs(2)).await;
        }
        session.end("stopped").await;
        true
    }
}

/// initialize, launch, the breakpoints, configurationDone; adapters answer launch before or
/// after configurationDone, so its answer is awaited last.
async fn configure(session: &Arc<Session>, plan: &AdapterPlan, target: &DebugTarget, breakpoints: HashMap<String, Vec<Value>>, mut initialized: oneshot::Receiver<()>) -> Result<(), String> {
    let capabilities = session
        .request(
            "initialize",
            json!({
                "clientID": "agentic-ide",
                "clientName": "AGENTCode",
                "adapterID": plan.name,
                "locale": "en",
                "linesStartAt1": true,
                "columnsStartAt1": true,
                "pathFormat": "path",
                "supportsVariableType": true,
                "supportsVariablePaging": false,
                "supportsRunInTerminalRequest": true,
                "supportsProgressReporting": false,
            }),
            REQUEST_TIMEOUT,
        )
        .await
        .map_err(|error| format!("{} did not start: {error}", plan.name))?;
    session.emit("debug-event", json!({ "event": "capabilities", "body": capabilities }));

    let mut launch = plan.launch.clone();
    for (key, value) in target.launch.as_object().into_iter().flatten() {
        launch[key] = value.clone();
    }
    let mut launched = {
        let session = session.clone();
        tokio::spawn(async move { session.request("launch", launch, LAUNCH_TIMEOUT).await })
    };
    let failed = |error: String| format!("{} could not start the program: {error}", plan.name);
    // debugpy and delve get ready ("initialized") before answering launch; lldb-dap answers launch
    // first, and a launch that fails (no such program, a Go build error) ends here. GDB places
    // breakpoints only once launch has loaded the program.
    let early = if plan.launch_first {
        Some((&mut launched).await.map_err(|error| error.to_string())?.map_err(failed)?)
    } else {
        tokio::select! {
            ready = tokio::time::timeout(INITIALIZED_TIMEOUT, &mut initialized) => {
                if ready.is_err() {
                    launched.abort();
                    return Err(format!("{} did not get ready", plan.name));
                }
                None
            }
            result = &mut launched => Some(result.map_err(|error| error.to_string())?.map_err(failed)?),
        }
    };
    if early.is_some() && tokio::time::timeout(INITIALIZED_TIMEOUT, &mut initialized).await.is_err() {
        return Err(format!("{} did not get ready", plan.name));
    }
    set_all_breakpoints(session, &breakpoints).await;
    if capabilities["exceptionBreakpointFilters"].is_array() {
        let _ = session.request("setExceptionBreakpoints", json!({ "filters": [] }), REQUEST_TIMEOUT).await;
    }
    // GDB answers "notStopped" here although all went well: only a failed launch counts.
    let _ = session.request("configurationDone", json!({}), REQUEST_TIMEOUT).await;
    if early.is_none() {
        (&mut launched).await.map_err(|error| error.to_string())?.map_err(failed)?;
    }
    Ok(())
}

/// The folder through no symbolic link. macOS keeps temporary folders behind /var -> /private/var,
/// and a project can be opened through a link. A compiler writes the real folder into the program
/// when it is given a file's relative name, and the linked one when given its full path (as CMake
/// does). Windows paths stay as they are (no \\?\ prefix).
fn real_path(path: &Path) -> PathBuf {
    if cfg!(windows) {
        return path.to_path_buf();
    }
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Stack frames name the project's files by their real path; the editor knows the project by the
/// path it was opened with.
fn frames_in_project_terms(mut body: Value, root: &Path, real_root: &Path) -> Value {
    if root == real_root {
        return body;
    }
    if let Some(frames) = body["stackFrames"].as_array_mut() {
        for frame in frames {
            let relative = frame["source"]["path"].as_str().and_then(|path| Path::new(path).strip_prefix(real_root).ok()).map(Path::to_path_buf);
            if let Some(relative) = relative {
                frame["source"]["path"] = json!(root.join(relative));
            }
        }
    }
    body
}

/// The breakpoints of one file (`path` is relative to the project). Through a linked project folder,
/// lldb-dap only matches the path the compiler wrote, which can be either: the breakpoints are set
/// under both, and each answer is the one that took. GDB matches both paths by itself.
async fn set_file_breakpoints(session: &Session, path: &str, list: &Value) -> Result<Value, String> {
    let request = |folder: &Path| json!({ "source": { "path": folder.join(path) }, "breakpoints": list });
    let body = session.request("setBreakpoints", request(&session.root), REQUEST_TIMEOUT).await?;
    if session.real_root == session.root || session.adapter != "lldb-dap" {
        return Ok(body);
    }
    let real = session.request("setBreakpoints", request(&session.real_root), REQUEST_TIMEOUT).await?;
    Ok(either_verified(body, &real))
}

/// For each breakpoint, the answer under the project's path, or the one under its real path when
/// only that one was placed.
fn either_verified(mut body: Value, real: &Value) -> Value {
    if let Some(list) = body["breakpoints"].as_array_mut() {
        for (index, breakpoint) in list.iter_mut().enumerate() {
            let other = &real["breakpoints"][index];
            if breakpoint["verified"] != true && other["verified"] == true {
                *breakpoint = other.clone();
            }
        }
    }
    body
}

async fn set_all_breakpoints(session: &Arc<Session>, breakpoints: &HashMap<String, Vec<Value>>) {
    for (path, list) in breakpoints {
        let result = set_file_breakpoints(session, path, &Value::from(list.clone())).await;
        if let Ok(body) = result {
            session.emit("debug-event", json!({ "event": "breakpoints", "body": { "path": path, "breakpoints": body["breakpoints"] } }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;

    #[derive(Default)]
    struct Recorder(StdMutex<Vec<(String, Value)>>);

    impl RunEvents for Recorder {
        fn emit(&self, event: &str, payload: Value) {
            self.0.lock().unwrap().push((event.to_string(), payload));
        }
    }

    impl Recorder {
        async fn wait_for(&self, what: impl Fn(&str, &Value) -> bool, seconds: u64) -> Option<Value> {
            let end = std::time::Instant::now() + Duration::from_secs(seconds);
            while std::time::Instant::now() < end {
                if let Some((_, payload)) = self.0.lock().unwrap().iter().find(|(event, payload)| what(event, payload)) {
                    return Some(payload.clone());
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            None
        }

        fn output(&self) -> String {
            self.0.lock().unwrap().iter().filter(|(event, _)| event == "run-output").filter_map(|(_, payload)| payload["text"].as_str().map(str::to_string)).collect()
        }

        fn clear(&self) {
            self.0.lock().unwrap().clear();
        }
    }

    #[cfg(unix)]
    #[test]
    fn frames_through_a_link_get_the_project_path_back() {
        let base = std::env::temp_dir().join(format!("agentic_debug_paths_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("real")).unwrap();
        std::os::unix::fs::symlink(base.join("real"), base.join("link")).unwrap();
        let (root, real) = (base.join("link"), real_path(&base.join("link")));
        assert_eq!(real, std::fs::canonicalize(base.join("real")).unwrap());
        let body = json!({ "stackFrames": [{ "source": { "path": real.join("src/main.cpp") } }, { "source": { "path": "/usr/include/c++/13/vector" } }, { "name": "no source" }] });
        let body = frames_in_project_terms(body, &root, &real);
        assert_eq!(body["stackFrames"][0]["source"]["path"], json!(root.join("src/main.cpp")));
        assert_eq!(body["stackFrames"][1]["source"]["path"], "/usr/include/c++/13/vector");
        assert!(body["stackFrames"][2].get("source").is_none());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn the_breakpoint_that_took_is_the_answer() {
        let body = json!({ "breakpoints": [{ "id": 1, "verified": false }, { "id": 2, "verified": true }, { "id": 3, "verified": false }] });
        let real = json!({ "breakpoints": [{ "id": 4, "verified": true }, { "id": 5, "verified": false }, { "id": 6, "verified": false }] });
        let ids: Vec<Value> = either_verified(body, &real)["breakpoints"].as_array().unwrap().iter().map(|breakpoint| breakpoint["id"].clone()).collect();
        assert_eq!(ids, vec![json!(4), json!(2), json!(3)]);
    }

    #[test]
    fn gdb_versions_are_read() {
        assert_eq!(gdb_major("GNU gdb (Ubuntu 15.1-1ubuntu1~24.04.1) 15.1\nCopyright"), Some(15));
        assert_eq!(gdb_major("GNU gdb (GDB) 13.2"), Some(13));
        assert_eq!(gdb_major(""), None);
    }

    #[tokio::test]
    async fn messages_are_framed_with_content_length() {
        let (client, server) = tokio::io::duplex(4096);
        let (mut read_side, mut write_side) = (BufReader::new(server), client);
        write_message(&mut write_side, &json!({ "type": "event", "event": "stopped", "body": { "text": "ă" } })).await.unwrap();
        let message = read_message(&mut read_side).await.unwrap();
        assert_eq!(message["body"]["text"], "ă");
    }

    const PROGRAM: &str = "#include <iostream>\n#include <vector>\n\nint sum(const std::vector<int>& values)\n{\n    int total = 0;\n    for(int value : values)\n        total += value;\n    return total;\n}\n\nint main()\n{\n    std::vector<int> numbers{1, 2, 3};\n    int n = 0;\n    std::cout << \"n = \" << std::flush;\n    std::cin >> n;\n    numbers.push_back(n);\n    int result = sum(numbers);\n    std::cout << \"result \" << result << std::endl;\n    return 0;\n}\n";

    fn compile(name: &str) -> Option<PathBuf> {
        let folder = std::env::temp_dir().join(format!("agentic_debug_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("main.cpp"), PROGRAM).unwrap();
        let status = std::process::Command::new("c++").args(["-g", "-O0", "-o", "main", "main.cpp"]).current_dir(&folder).status().ok()?;
        status.success().then_some(folder)
    }

    fn target(folder: &Path, adapter: &str) -> DebugTarget {
        DebugTarget {
            run_id: 7,
            project_root: folder.to_path_buf(),
            adapters: vec![adapter.to_string()],
            program: folder.join("main").to_string_lossy().into_owned(),
            args: Vec::new(),
            cwd: folder.to_path_buf(),
            env: HashMap::new(),
            launch: json!({}),
        }
    }

    /// Where the program was built. Linked: the project is opened through a symbolic link, as
    /// macOS does with its temporary folders (/var -> /private/var). The compiler then writes the
    /// real folder when it is given a relative file name, and the linked one when it is given the
    /// file's full path through the link (as the CMake build of a single file does).
    #[derive(Clone, Copy, PartialEq)]
    #[cfg_attr(windows, allow(dead_code))]
    enum Layout {
        Plain,
        LinkedRelative,
        LinkedFullPath,
    }

    /// The whole loop with a real debugger: stop at a breakpoint inside sum() after typing the
    /// input, read the stack and a variable, step, continue to the end.
    async fn debug_a_cpp_program(adapter: &str, layout: Layout) {
        let name = match layout {
            Layout::Plain => adapter.to_string(),
            Layout::LinkedRelative => format!("{adapter}_relative"),
            Layout::LinkedFullPath => format!("{adapter}_full"),
        };
        let Some(compiled) = compile(&name) else { return };
        let folder = if layout == Layout::Plain {
            compiled.clone()
        } else {
            let link = compiled.with_extension("link");
            let _ = std::fs::remove_file(&link);
            #[cfg(unix)]
            std::os::unix::fs::symlink(&compiled, &link).unwrap();
            link
        };
        if layout == Layout::LinkedFullPath {
            let status = std::process::Command::new("c++").args(["-g", "-O0", "-o", "main"]).arg(folder.join("main.cpp")).current_dir(&folder).status().unwrap();
            assert!(status.success());
        }
        let manager = DebugManager::default();
        let recorder = Arc::new(Recorder::default());
        let breakpoints = HashMap::from([("main.cpp".to_string(), vec![json!({ "line": 8 })])]);
        let started = manager.start(recorder.clone(), target(&folder, adapter), breakpoints).await.unwrap();
        assert!(matches!(started, Started::Session));
        assert!(manager.active().await);
        let verified = recorder.wait_for(|event, payload| event == "debug-event" && payload["event"] == "breakpoints", 10).await.unwrap();
        assert_eq!(verified["body"]["breakpoints"][0]["verified"], true, "{verified}");

        assert!(recorder.wait_for(|event, payload| event == "run-output" && payload["text"].as_str().unwrap_or("").contains("n = "), 15).await.is_some(), "{}", recorder.output());
        assert!(manager.send_input("5\n".to_string()).await);
        let stopped = recorder.wait_for(|event, payload| event == "debug-event" && payload["event"] == "stopped", 15).await.expect("stopped at the breakpoint");
        let thread = stopped["body"]["threadId"].clone();
        let stack = manager.request("stackTrace", json!({ "threadId": thread, "levels": 20 })).await.unwrap();
        let top = &stack["stackFrames"][0];
        assert_eq!(top["line"], 8);
        assert!(top["name"].as_str().unwrap().contains("sum"), "{top}");
        assert_eq!(top["source"]["path"].as_str().unwrap(), folder.join("main.cpp").to_string_lossy(), "the project's own path, as the editor knows it");
        let scopes = manager.request("scopes", json!({ "frameId": top["id"] })).await.unwrap();
        // lldb-dap puts arguments and locals in one scope, GDB in two.
        let mut names = Vec::new();
        for scope in scopes["scopes"].as_array().unwrap().iter().filter(|scope| scope["name"] == "Locals" || scope["name"] == "Arguments") {
            let variables = manager.request("variables", json!({ "variablesReference": scope["variablesReference"] })).await.unwrap();
            names.extend(variables["variables"].as_array().unwrap().iter().filter_map(|variable| variable["name"].as_str().map(str::to_string)));
        }
        assert!(names.iter().any(|name| name == "total") && names.iter().any(|name| name == "values"), "{names:?} in {scopes}");

        // Breakpoints change while debugging: removing it lets the program finish.
        manager.set_breakpoints("main.cpp", Vec::new()).await.unwrap();
        recorder.clear();
        manager.request("continue", json!({ "threadId": thread })).await.unwrap();
        let exit = recorder.wait_for(|event, _| event == "run-exit", 20).await.expect("the program ended");
        assert_eq!(exit["runId"], 7);
        assert_eq!(exit["code"], 0, "{exit}");
        assert!(recorder.output().contains("result 11"), "the typed 5 reached the program: {}", recorder.output());
        assert!(recorder.wait_for(|event, payload| event == "debug-status" && payload["state"] == "ended", 5).await.is_some());
        assert!(!manager.active().await);
        if layout != Layout::Plain {
            let _ = std::fs::remove_file(&folder);
        }
        let _ = std::fs::remove_dir_all(compiled);
    }

    #[tokio::test]
    async fn lldb_dap_debugs_a_cpp_program_with_input() {
        if crate::toolchain::find_tool("lldb-dap").is_none() {
            return;
        }
        debug_a_cpp_program("lldb-dap", Layout::Plain).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn lldb_dap_debugs_a_project_opened_through_a_link() {
        if crate::toolchain::find_tool("lldb-dap").is_none() {
            return;
        }
        debug_a_cpp_program("lldb-dap", Layout::LinkedRelative).await;
        debug_a_cpp_program("lldb-dap", Layout::LinkedFullPath).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn gdb_debugs_a_project_opened_through_a_link() {
        if crate::toolchain::find_tool("gdb").is_none() {
            return;
        }
        debug_a_cpp_program("gdb", Layout::LinkedRelative).await;
        debug_a_cpp_program("gdb", Layout::LinkedFullPath).await;
    }

    #[tokio::test]
    async fn gdb_debugs_a_cpp_program_with_input() {
        if crate::toolchain::find_tool("gdb").is_none() || cfg!(windows) {
            return;
        }
        debug_a_cpp_program("gdb", Layout::Plain).await;
    }

    #[tokio::test]
    async fn stop_ends_a_paused_session() {
        if crate::toolchain::find_tool("lldb-dap").is_none() {
            return;
        }
        let Some(folder) = compile("stop") else { return };
        let manager = DebugManager::default();
        let recorder = Arc::new(Recorder::default());
        let breakpoints = HashMap::from([("main.cpp".to_string(), vec![json!({ "line": 14 })])]);
        manager.start(recorder.clone(), target(&folder, "lldb-dap"), breakpoints).await.unwrap();
        assert!(recorder.wait_for(|event, payload| event == "debug-event" && payload["event"] == "stopped", 15).await.is_some());
        assert!(manager.stop().await);
        let exit = recorder.wait_for(|event, _| event == "run-exit", 5).await.unwrap();
        assert_eq!(exit["phase"], "stopped");
        assert!(!manager.active().await);
        assert!(manager.request("threads", json!({})).await.is_err());
        let _ = std::fs::remove_dir_all(folder);
    }

    /// debugpy starts the program through the IDE (runInTerminal): input, output, a breakpoint.
    #[tokio::test]
    async fn debugpy_debugs_a_python_program_with_input() {
        if crate::toolchain::find_tool("debugpy").is_none() {
            return;
        }
        let folder = std::env::temp_dir().join(format!("agentic_debug_python_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let script = "def total(values):\n    result = sum(values)\n    return result\n\nname = input('name? ')\nprint('hello', name, total([1, 2, 3]))\n";
        std::fs::write(folder.join("main.py"), script).unwrap();
        let manager = DebugManager::default();
        let recorder = Arc::new(Recorder::default());
        let mut python = target(&folder, "debugpy");
        python.program = folder.join("main.py").to_string_lossy().into_owned();
        let breakpoints = HashMap::from([("main.py".to_string(), vec![json!({ "line": 3 })])]);
        assert!(matches!(manager.start(recorder.clone(), python, breakpoints).await.unwrap(), Started::Session));
        assert!(recorder.wait_for(|event, payload| event == "run-output" && payload["text"].as_str().unwrap_or("").contains("name? "), 20).await.is_some(), "{}", recorder.output());
        assert!(manager.send_input("Ana\n".to_string()).await);
        let stopped = recorder.wait_for(|event, payload| event == "debug-event" && payload["event"] == "stopped", 20).await.expect("stopped in total()");
        let thread = stopped["body"]["threadId"].clone();
        let stack = manager.request("stackTrace", json!({ "threadId": thread })).await.unwrap();
        let frame = &stack["stackFrames"][0];
        assert_eq!(frame["name"], "total");
        let evaluated = manager.request("evaluate", json!({ "expression": "result * 2", "frameId": frame["id"], "context": "hover" })).await.unwrap();
        assert_eq!(evaluated["result"], "12");
        manager.request("continue", json!({ "threadId": thread })).await.unwrap();
        let exit = recorder.wait_for(|event, _| event == "run-exit", 20).await.expect("the program ended");
        assert_eq!(exit["code"], 0, "{exit}");
        assert!(recorder.output().contains("hello Ana 6"), "{}", recorder.output());
        let _ = std::fs::remove_dir_all(folder);
    }

    #[tokio::test]
    async fn a_missing_debugger_is_reported_with_how_to_install_it() {
        let folder = std::env::temp_dir();
        let mut missing = target(&folder, "no-such-debugger");
        missing.adapters = vec!["dlv".to_string()];
        if crate::toolchain::find_tool("dlv").is_some() {
            return;
        }
        match DebugManager::default().start(Arc::new(Recorder::default()), missing, HashMap::new()).await.unwrap() {
            Started::Missing { tool, installable, .. } => {
                assert_eq!(tool, "dlv");
                assert!(installable);
            }
            Started::Session => panic!("dlv is not installed"),
        }
    }
}
