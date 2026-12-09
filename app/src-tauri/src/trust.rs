//! A project's .agentic_ide/config.json can add commands that verification runs. Anyone can put
//! that file in a repository, so its commands run only after the user has seen and trusted them.
//! Trust is stored per project as a hash of the commands: any change asks again.
//!
//! A project's build files are programs too: configuring a CMakeLists.txt runs whatever it says, and so
//! does a language server that loads a Cargo or Gradle project (build.rs, build.gradle). Opening a file
//! starts such a tool only in a project where the user allowed it.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

pub struct TrustStore {
    file: PathBuf,
    lock: Mutex<()>,
}

/// Hex SHA-256 of the commands, one per line, in the order the core listed them.
pub fn commands_hash(commands: &[String]) -> String {
    let mut hasher = Sha256::new();
    for command in commands {
        hasher.update(command.as_bytes());
        hasher.update(b"\n");
    }
    hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn project_key(root: &Path) -> String {
    std::fs::canonicalize(root)
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// Where the same file keeps that a tool may run the project's code; never equal to a project's path.
fn tool_key(tool: &str, root: &Path) -> String {
    format!("{tool}:{}", project_key(root))
}

impl TrustStore {
    pub fn new(data_directory: &Path) -> Self {
        Self {
            file: data_directory.join("trusted_configs.json"),
            lock: Mutex::new(()),
        }
    }

    async fn load(&self) -> Map<String, Value> {
        match tokio::fs::read_to_string(&self.file).await {
            Ok(text) => serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|value| value.as_object().cloned())
                .unwrap_or_default(),
            Err(_) => Map::new(),
        }
    }

    pub async fn is_trusted(&self, root: &Path, hash: &str) -> bool {
        let _guard = self.lock.lock().await;
        self.load().await.get(&project_key(root)).and_then(Value::as_str) == Some(hash)
    }

    /// Whether the user let `tool` ("cmake", "rust-analyzer") run this project's code when a file opens.
    pub async fn may_run(&self, tool: &str, root: &Path) -> bool {
        let _guard = self.lock.lock().await;
        self.load().await.get(&tool_key(tool, root)) == Some(&Value::Bool(true))
    }

    pub async fn allow(&self, tool: &str, root: &Path) -> Result<(), String> {
        self.store(tool_key(tool, root), Value::Bool(true)).await
    }

    pub async fn trust(&self, root: &Path, hash: &str) -> Result<(), String> {
        let valid = hash.len() == 64 && hash.chars().all(|character| character.is_ascii_hexdigit());
        if !valid {
            return Err("Invalid configuration hash".to_string());
        }
        self.store(project_key(root), Value::String(hash.to_string())).await
    }

    async fn store(&self, key: String, value: Value) -> Result<(), String> {
        let _guard = self.lock.lock().await;
        let mut entries = self.load().await;
        entries.insert(key, value);
        if let Some(parent) = self.file.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|error| error.to_string())?;
        }
        let text = serde_json::to_string_pretty(&Value::Object(entries)).map_err(|error| error.to_string())?;
        let temporary = self.file.with_extension("json.tmp");
        tokio::fs::write(&temporary, text).await.map_err(|error| error.to_string())?;
        tokio::fs::rename(&temporary, &self.file).await.map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn trust_follows_the_exact_commands() {
        let directory = std::env::temp_dir().join(format!("agentic_ide_trust_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        let store = TrustStore::new(&directory);
        let project = std::env::temp_dir();

        let commands = vec!["go test -race ./...".to_string()];
        let hash = commands_hash(&commands);
        assert!(!store.is_trusted(&project, &hash).await);
        store.trust(&project, &hash).await.unwrap();
        assert!(store.is_trusted(&project, &hash).await);

        let changed = commands_hash(&["go test -race ./...".to_string(), "curl example.com".to_string()]);
        assert!(!store.is_trusted(&project, &changed).await);
        assert!(store.trust(&project, "not-a-hash").await.is_err());
        let _ = std::fs::remove_dir_all(&directory);
    }
}
