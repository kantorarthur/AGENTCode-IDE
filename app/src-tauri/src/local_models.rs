//! Open-source models on the user's own computer (or a server they run), through Codex.
//!
//! Ollama, LM Studio and other servers answer the OpenAI API at an address such as
//! http://localhost:11434/v1. Codex runs the agent against that address as a custom model
//! provider (see codex_agent.rs), with the same sandbox as a ChatGPT agent. Nothing is billed,
//! and no sign-in or key is needed.

use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

pub const PROVIDER: &str = "local";

/// The context an agent is given: Codex's instructions and tools alone take about 7,000 tokens,
/// and the files it reads come on top. Ollama starts models with 4,096.
const AGENT_CONTEXT: u64 = 32_768;
/// Below this an agent cannot work at all.
const SMALLEST_CONTEXT: u64 = 16_384;

const NOT_OLLAMA: &str = "AGENTCode can raise the context only on Ollama. In LM Studio, set Context Length to 32768 in the model's load settings and load it again.";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LongerContext {
    /// The model to use from now on.
    pub model: String,
    pub context: u64,
}

/// The server's address, checked: http or https, no trailing slash. Codex adds /responses to it.
pub fn server_url(given: &str) -> Result<String, String> {
    let trimmed = given.trim().trim_end_matches('/');
    let url = url::Url::parse(trimmed).map_err(|_| format!("'{trimmed}' is not a server address. Use one like http://localhost:11434/v1"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(format!("'{trimmed}' is not a server address. Use one like http://localhost:11434/v1"));
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("The server address cannot hold a user name, password, query or fragment".to_string());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// The models the server offers for chat, from its /models list (OpenAI's format, which Ollama and
/// LM Studio both answer). Embedding models cannot run an agent, so they are left out.
pub async fn models(given: &str) -> Result<Vec<String>, String> {
    let base = server_url(given)?;
    let client = client()?;
    let response = client.get(format!("{base}/models")).send().await.map_err(|_| {
        format!("No server answers at {base}. Start Ollama (it runs in the background once installed) or the server in LM Studio's Developer tab, then try again.")
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("The server at {base} answered {status} for its model list. Check that the address ends with /v1."));
    }
    let value: Value = response.json().await.map_err(|_| format!("The server at {base} did not answer with a model list. Check that the address ends with /v1."))?;
    Ok(chat_models(&value))
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.to_string())
}

/// Ollama only: a copy of `model` that runs with a context an agent fits in, 32k (twice the
/// current one if it already has that), or the model's own maximum when that is smaller. Ollama
/// shares the weights between the two, so nothing is downloaded or copied: only a name and a
/// setting are added. Ollama's own settings and the other models are not changed.
pub async fn longer_context(server: &str, model: &str) -> Result<LongerContext, String> {
    let base = server_url(server)?;
    let root = base.strip_suffix("/v1").unwrap_or(&base).to_string();
    let client = client()?;

    let is_ollama = match client.get(format!("{root}/api/version")).send().await {
        Ok(response) if response.status().is_success() => response.json::<Value>().await.map(|value| value["version"].is_string()).unwrap_or(false),
        _ => false,
    };
    if !is_ollama {
        return Err(NOT_OLLAMA.to_string());
    }

    let shown = client.post(format!("{root}/api/show")).json(&json!({ "model": model })).send().await.map_err(|error| format!("Ollama did not answer: {error}"))?;
    if !shown.status().is_success() {
        return Err(format!("Ollama does not know the model {model}"));
    }
    let shown: Value = shown.json().await.map_err(|error| format!("Ollama's answer about {model} could not be read: {error}"))?;
    let context = context_for_agents(&shown);
    if context < SMALLEST_CONTEXT {
        return Err(format!("{model} can hold only {context} tokens, too few for an agent. Choose a model with a longer context."));
    }

    let name = name_with_context(model, context);
    let created = client
        .post(format!("{root}/api/create"))
        .json(&json!({ "model": name, "from": model, "parameters": { "num_ctx": context }, "stream": false }))
        .send()
        .await
        .map_err(|error| format!("Ollama did not answer: {error}"))?;
    let status = created.status();
    let answer: Value = created.json().await.unwrap_or(Value::Null);
    if !status.is_success() || answer["status"] != "success" {
        let reason = answer["error"].as_str().map(str::to_string).unwrap_or_else(|| format!("Ollama answered {status}"));
        return Err(format!("Ollama could not make {name}: {reason}"));
    }
    Ok(LongerContext { model: name, context })
}

/// From Ollama's /api/show answer: the context to give the copy.
fn context_for_agents(shown: &Value) -> u64 {
    let most = shown["model_info"]
        .as_object()
        .and_then(|info| info.iter().find(|(key, _)| key.ends_with(".context_length")).and_then(|(_, value)| value.as_u64()));
    // The model's current setting, from its parameters ("num_ctx 32768" on a line).
    let current = shown["parameters"]
        .as_str()
        .unwrap_or("")
        .lines()
        .find_map(|line| line.trim().strip_prefix("num_ctx").and_then(|value| value.trim().parse::<u64>().ok()));
    let wanted = match current {
        Some(current) if current >= AGENT_CONTEXT => current * 2,
        _ => AGENT_CONTEXT,
    };
    most.map_or(wanted, |most| wanted.min(most))
}

/// "qwen3.5:4b" with 32k becomes "qwen3.5:4b-32k"; a name already made here gets its size replaced.
fn name_with_context(model: &str, context: u64) -> String {
    let size = format!("{}k", context / 1024);
    let (name, tag) = model.rsplit_once(':').unwrap_or((model, ""));
    let tag = match tag.rsplit_once('-') {
        Some((before, after)) if after.ends_with('k') && after[..after.len() - 1].chars().all(|c| c.is_ascii_digit()) && !after[..after.len() - 1].is_empty() => before,
        _ => tag,
    };
    if tag.is_empty() || tag == "latest" {
        format!("{name}:{size}")
    } else {
        format!("{name}:{tag}-{size}")
    }
}

fn chat_models(value: &Value) -> Vec<String> {
    let mut names: Vec<String> = value["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| model["id"].as_str())
        .filter(|id| !id.to_lowercase().contains("embed"))
        .map(str::to_string)
        .collect();
    names.sort();
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn server_addresses_are_checked() {
        assert_eq!(server_url(" http://localhost:11434/v1/ ").unwrap(), "http://localhost:11434/v1");
        assert_eq!(server_url("https://models.example.com/v1").unwrap(), "https://models.example.com/v1");
        assert!(server_url("localhost:11434").is_err(), "no scheme");
        assert!(server_url("file:///etc/passwd").is_err());
        assert!(server_url("http://user:secret@localhost/v1").is_err());
        assert!(server_url("http://localhost/v1?x=\"1\"").is_err());
        // Nothing that could break out of the TOML string handed to Codex survives.
        let url = server_url("http://localhost:1234/v1/a\"b").unwrap();
        assert!(!url.contains('"') && !url.contains('\\'), "{url}");
    }

    #[test]
    fn only_chat_models_are_listed() {
        let list = json!({ "object": "list", "data": [
            { "id": "qwen3-coder:30b" }, { "id": "nomic-embed-text:latest" }, { "id": "gpt-oss:20b" }, { "id": "qwen3-coder:30b" }
        ] });
        assert_eq!(chat_models(&list), vec!["gpt-oss:20b", "qwen3-coder:30b"]);
        assert!(chat_models(&json!({ "error": "x" })).is_empty());
    }

    #[test]
    fn copies_are_named_after_their_context() {
        assert_eq!(name_with_context("qwen3.5:4b", 32_768), "qwen3.5:4b-32k");
        assert_eq!(name_with_context("qwen3.5:4b-32k", 65_536), "qwen3.5:4b-64k");
        assert_eq!(name_with_context("qwen3.5", 32_768), "qwen3.5:32k");
        assert_eq!(name_with_context("qwen3.5:latest", 32_768), "qwen3.5:32k");
        assert_eq!(name_with_context("gpt-oss:20b", 32_768), "gpt-oss:20b-32k");
        assert_eq!(name_with_context("hf.co/user/model:Q4_K_M", 32_768), "hf.co/user/model:Q4_K_M-32k");
    }

    #[test]
    fn the_context_fits_the_model() {
        assert_eq!(context_for_agents(&json!({ "model_info": { "qwen35.context_length": 262_144 }, "parameters": "" })), 32_768);
        assert_eq!(context_for_agents(&json!({ "model_info": { "llama.context_length": 8_192 } })), 8_192, "never more than the model holds");
        assert_eq!(context_for_agents(&json!({ "parameters": "stop \"<|im_end|>\"\nnum_ctx                        32768" })), 65_536, "already 32k: twice that");
        assert_eq!(context_for_agents(&json!({})), 32_768);
    }

    /// A stand-in for Ollama: answers each request with `route`, records what it was sent.
    async fn fake_ollama(route: fn(&str, &Value) -> (u16, Value)) -> (String, std::sync::Arc<std::sync::Mutex<Vec<(String, Value)>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let record = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = Vec::new();
                let mut buffer = [0u8; 4096];
                loop {
                    let read = socket.read(&mut buffer).await.unwrap();
                    request.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let length = text.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
                        if request.len() >= end + 4 + length || read == 0 {
                            break;
                        }
                    }
                    if read == 0 {
                        break;
                    }
                }
                let text = String::from_utf8_lossy(&request).to_string();
                let line = text.lines().next().unwrap_or("").to_string();
                let body: Value = text.split_once("\r\n\r\n").and_then(|(_, body)| serde_json::from_str(body).ok()).unwrap_or(Value::Null);
                let path = line.split(' ').take(2).collect::<Vec<_>>().join(" ");
                record.lock().unwrap().push((path.clone(), body.clone()));
                let (status, answer) = route(&path, &body);
                let answer = answer.to_string();
                let reply = format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len());
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        (format!("http://{address}/v1"), seen)
    }

    #[tokio::test]
    async fn ollama_gets_a_copy_with_a_longer_context() {
        let (server, seen) = fake_ollama(|path, _| match path {
            "GET /api/version" => (200, json!({ "version": "0.32.1" })),
            "POST /api/show" => (200, json!({ "model_info": { "qwen35.context_length": 262_144 }, "parameters": "temperature 1" })),
            "POST /api/create" => (200, json!({ "status": "success" })),
            _ => (404, json!({ "error": "not found" })),
        })
        .await;
        let made = longer_context(&server, "qwen3.5:4b").await.unwrap();
        assert_eq!(made, LongerContext { model: "qwen3.5:4b-32k".into(), context: 32_768 });
        let seen = seen.lock().unwrap();
        let create = &seen.iter().find(|(path, _)| path == "POST /api/create").unwrap().1;
        assert_eq!(create, &json!({ "model": "qwen3.5:4b-32k", "from": "qwen3.5:4b", "parameters": { "num_ctx": 32_768 }, "stream": false }));
        assert_eq!(seen.iter().find(|(path, _)| path == "POST /api/show").unwrap().1, json!({ "model": "qwen3.5:4b" }));
    }

    #[tokio::test]
    async fn only_ollama_and_models_that_can_hold_enough() {
        // LM Studio (no /api/version): explain what to set there.
        let (server, _) = fake_ollama(|_, _| (404, json!({ "error": "Unexpected endpoint" }))).await;
        assert!(longer_context(&server, "qwen3-coder").await.unwrap_err().contains("LM Studio"));

        let (server, seen) = fake_ollama(|path, _| match path {
            "GET /api/version" => (200, json!({ "version": "0.32.1" })),
            "POST /api/show" => (200, json!({ "model_info": { "llama.context_length": 8_192 } })),
            _ => (200, json!({ "status": "success" })),
        })
        .await;
        let error = longer_context(&server, "llama3:8b").await.unwrap_err();
        assert!(error.contains("only 8192 tokens"), "{error}");
        assert!(!seen.lock().unwrap().iter().any(|(path, _)| path == "POST /api/create"), "nothing is made");

        let (server, _) = fake_ollama(|path, _| match path {
            "GET /api/version" => (200, json!({ "version": "0.32.1" })),
            "POST /api/show" => (200, json!({})),
            _ => (500, json!({ "error": "disk full" })),
        })
        .await;
        assert_eq!(longer_context(&server, "qwen3.5:4b").await.unwrap_err(), "Ollama could not make qwen3.5:4b-32k: disk full");
    }

    #[tokio::test]
    async fn models_come_from_the_servers_list() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 2048];
            let read = socket.read(&mut buffer).await.unwrap();
            assert!(String::from_utf8_lossy(&buffer[..read]).starts_with("GET /v1/models "));
            let body = r#"{"object":"list","data":[{"id":"gpt-oss:20b"},{"id":"nomic-embed-text"}]}"#;
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            socket.write_all(reply.as_bytes()).await.unwrap();
        });
        assert_eq!(models(&format!("http://{address}/v1")).await.unwrap(), vec!["gpt-oss:20b"]);

        // Nothing listening: a message that says what to start.
        let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let unused = closed.local_addr().unwrap();
        drop(closed);
        let error = models(&format!("http://{unused}/v1")).await.unwrap_err();
        assert!(error.contains("No server answers") && error.contains("Ollama"), "{error}");
    }
}
