//! Talks to the C++ agentcore sidecar over stdin/stdout, one JSON object per line.
//! Responses can arrive out of order (the core serves requests on a thread pool),
//! so each request gets an id and waits on its own channel.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, String>>>;

/// One run of the sidecar.
struct Core {
    stdin: ChildStdin,
    /// None once the process has ended: nobody would answer.
    pending: Arc<Mutex<Option<PendingMap>>>,
    _child: Child,
}

/// The sidecar, started again with the next call when it has ended (a crash, or killed from outside):
/// without it nothing in the app works, so one bad file must not end it for good.
pub struct CoreBridge {
    path: PathBuf,
    core: Mutex<Core>,
    next_id: AtomicU64,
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

impl Core {
    fn start(path: &Path) -> Result<Self, String> {
        let mut command = Command::new(path);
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

        let pending = Arc::new(Mutex::new(Some(PendingMap::new())));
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
                let Some(sender) = reader_pending.lock().await.as_mut().and_then(|pending| pending.remove(&id)) else {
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
            for (_, sender) in reader_pending.lock().await.take().into_iter().flatten() {
                let _ = sender.send(Err("agentcore stopped".to_string()));
            }
        });
        Ok(Self { stdin, pending, _child: child })
    }

    /// Sends a request; None when the process has ended.
    async fn send(&mut self, id: u64, line: &str) -> Option<oneshot::Receiver<Result<Value, String>>> {
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.as_mut()?.insert(id, sender);
        let written = match self.stdin.write_all(line.as_bytes()).await {
            Ok(()) => self.stdin.flush().await,
            Err(error) => Err(error),
        };
        written.ok().map(|()| receiver)
    }
}

impl CoreBridge {
    pub async fn spawn(path: PathBuf) -> Result<Self, String> {
        let core = Core::start(&path)?;
        Ok(Self { path, core: Mutex::new(core), next_id: AtomicU64::new(1) })
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut line = json!({ "id": id, "method": method, "params": params }).to_string();
        line.push('\n');
        let receiver = {
            let mut core = self.core.lock().await;
            match core.send(id, &line).await {
                Some(receiver) => receiver,
                None => {
                    log::warn!("agentcore had stopped; starting it again");
                    *core = Core::start(&self.path)?;
                    core.send(id, &line).await.ok_or("Cannot reach agentcore")?
                }
            }
        };
        receiver
            .await
            .map_err(|_| "agentcore stopped".to_string())?
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_core_that_stopped_starts_again() {
        let Some(path) = locate_core() else { return };
        let core = CoreBridge::spawn(path).await.unwrap();
        assert!(core.call("core.info", Value::Null).await.is_ok());
        for _ in 0..2 {
            core.core.lock().await._child.start_kill().unwrap();
            // A call that meets the dying process may fail; the next ones work.
            let _ = core.call("core.info", Value::Null).await;
            assert!(core.call("core.info", Value::Null).await.is_ok());
        }
    }
}
