//! Talks to the C++ agentcore sidecar over stdin/stdout, one JSON object per line.
//! Responses can arrive out of order (the core serves requests on a thread pool),
//! so each request gets an id and waits on its own channel.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, String>>>;

pub struct CoreBridge {
    stdin: Mutex<ChildStdin>,
    pending: Arc<Mutex<PendingMap>>,
    next_id: AtomicU64,
    _child: Mutex<Child>,
}

#[cfg(windows)]
const CORE_FILE_NAME: &str = "agentcore.exe";
#[cfg(not(windows))]
const CORE_FILE_NAME: &str = "agentcore";

/// Order: AGENTCORE_PATH, next to the app binary (bundled sidecar), then the dev build in core/build.
pub fn locate_core() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("AGENTCORE_PATH") {
        return Some(PathBuf::from(path));
    }
    if let Some(directory) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from)) {
        let bundled = directory.join(CORE_FILE_NAME);
        if bundled.exists() {
            return Some(bundled);
        }
    }
    let core_directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../core");
    ["build/agentcore", "build/Release/agentcore", "build-gcc/agentcore"]
        .iter()
        .map(|relative| core_directory.join(relative).with_file_name(CORE_FILE_NAME))
        .find(|candidate| candidate.exists())
}

impl CoreBridge {
    pub async fn spawn(path: PathBuf) -> Result<Self, String> {
        let mut command = Command::new(&path);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = command
            .spawn()
            .map_err(|error| format!("Cannot start agentcore at {}: {error}", path.display()))?;
        let stdin = child.stdin.take().ok_or("agentcore has no stdin")?;
        let stdout = child.stdout.take().ok_or("agentcore has no stdout")?;

        let pending: Arc<Mutex<PendingMap>> = Arc::new(Mutex::new(HashMap::new()));
        let reader_pending = pending.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let Some(id) = message.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let Some(sender) = reader_pending.lock().await.remove(&id) else {
                    continue;
                };
                let result = match message.get("error") {
                    Some(error) => Err(error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("agentcore error")
                        .to_string()),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = sender.send(result);
            }
            for (_, sender) in reader_pending.lock().await.drain() {
                let _ = sender.send(Err("agentcore stopped".to_string()));
            }
        });

        Ok(Self {
            stdin: Mutex::new(stdin),
            pending,
            next_id: AtomicU64::new(1),
            _child: Mutex::new(child),
        })
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.insert(id, sender);

        let mut line = json!({ "id": id, "method": method, "params": params }).to_string();
        line.push('\n');
        let write_result = {
            let mut stdin = self.stdin.lock().await;
            match stdin.write_all(line.as_bytes()).await {
                Ok(()) => stdin.flush().await,
                Err(error) => Err(error),
            }
        };
        if let Err(error) = write_result {
            self.pending.lock().await.remove(&id);
            return Err(format!("Cannot reach agentcore: {error}"));
        }

        receiver
            .await
            .map_err(|_| "agentcore stopped".to_string())?
    }
}
