//! Inline suggestions (ghost text): one short Messages API call to Claude Haiku per pause in typing.
//!
//! The frontend sends the code around the cursor; this module refuses files that must not leave
//! the computer (ignored by git, or secrets such as .env and keys), asks the model, cleans the
//! answer and reports what the call cost. A newer keystroke cancels the call in flight.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::task::AbortHandle;

pub const MODEL: &str = "claude-haiku-5-5";
const MESSAGES_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2023-06-01";
const MAX_TOKENS: u32 = 128;
/// Anthropic's multipliers on the input price: writing the cache (5 minutes) and reading it.
const CACHE_WRITE: f64 = 1.25;
const CACHE_READ: f64 = 0.1;
/// git check-ignore answers are reused this long.
const IGNORE_CACHE: Duration = Duration::from_secs(60);

const SYSTEM: &str = "You complete code in an editor. The user's file is shown with the marker <CURSOR> where the cursor is. \
Reply with only the text to insert at <CURSOR>: no explanations, no Markdown code fences, and no repetition of the text \
before or after the cursor. Continue the current line and at most a few lines after it, stopping where a programmer \
would naturally pause. Follow the file's style and indentation. If nothing useful fits, reply with nothing.";

/// The code around the cursor, as the frontend cuts it.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InlineRequest {
    pub request_id: String,
    pub project_root: String,
    /// Relative to the project root.
    pub path: String,
    /// "C++23", "Python 3.12" or the editor language.
    pub language: String,
    /// Whole lines before the cursor's line: the part that stays the same while typing on one line.
    pub before: String,
    /// The cursor's line, up to the cursor.
    pub line_before: String,
    /// The rest of the cursor's line and the lines after it.
    pub after: String,
    /// The file's symbols from the language server, one per line, or empty.
    pub symbols: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InlineSuggestion {
    pub text: String,
    pub cost_usd: f64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub milliseconds: u64,
}

/// Prices of the model in USD per million tokens (from the core's price list).
#[derive(Clone, Copy, Debug)]
pub struct Prices {
    pub input: f64,
    pub output: f64,
}

#[derive(Default)]
pub struct InlineState {
    running: Mutex<HashMap<String, AbortHandle>>,
    ignored: Mutex<HashMap<PathBuf, (bool, Instant)>>,
}

impl InlineState {
    /// Stops a call in flight; its result is dropped.
    pub fn cancel(&self, request_id: &str) {
        if let Some(handle) = self.running.lock().ok().and_then(|mut running| running.remove(request_id)) {
            handle.abort();
        }
    }

    /// True when git ignores the file. A folder that is not a repository, or no git, ignores nothing.
    async fn ignored_by_git(&self, root: &Path, relative: &str) -> bool {
        let key = root.join(relative);
        if let Some((ignored, at)) = self.ignored.lock().ok().and_then(|cache| cache.get(&key).copied()) {
            if at.elapsed() < IGNORE_CACHE {
                return ignored;
            }
        }
        let output = crate::process::command("git", root).args(["check-ignore", "-q", "--", relative]).stdin(std::process::Stdio::null()).output().await;
        let ignored = output.map(|output| output.status.code() == Some(0)).unwrap_or(false);
        if let Ok(mut cache) = self.ignored.lock() {
            cache.insert(key, (ignored, Instant::now()));
        }
        ignored
    }
}

/// Files whose content must never be sent: secrets by name or extension.
pub fn is_secret(path: &str) -> bool {
    // Both separators, whatever the platform: paths can come from Windows projects.
    let name = path.rsplit(['/', '\\']).next().unwrap_or("").to_lowercase();
    let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_string()).unwrap_or_default();
    name == ".env"
        || name.starts_with(".env.")
        || name.starts_with("id_rsa")
        || name.starts_with("id_ed25519")
        || name.starts_with("id_ecdsa")
        || name == ".npmrc"
        || name == ".pypirc"
        || name == ".netrc"
        || name == "credentials.json"
        || ["pem", "key", "p12", "pfx", "keystore", "jks", "asc", "gpg"].contains(&extension.as_str())
}

/// The request body: the system prompt, then the file in two parts. The first part (everything up
/// to the cursor's line) is marked for caching, so typing along one line reads it from the cache.
fn body(request: &InlineRequest) -> Value {
    let mut header = format!("File: {} ({})\n", request.path, request.language);
    if !request.symbols.trim().is_empty() {
        header.push_str(&format!("Symbols defined in this file:\n{}\n", request.symbols.trim_end()));
    }
    header.push_str("\n```\n");
    let stable = format!("{header}{}", request.before);
    let moving = format!("{}<CURSOR>{}\n```", request.line_before, request.after);
    json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        // Haiku 5.5 thinks by default, and thinking counts toward max_tokens: a suggestion could end
        // before any text. Off is accepted at the default effort (medium). Sampling parameters
        // (temperature, top_p, top_k) are refused by this model, so none are sent.
        "thinking": { "type": "disabled" },
        "system": SYSTEM,
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": stable, "cache_control": { "type": "ephemeral" } },
                { "type": "text", "text": moving }
            ]
        }]
    })
}

/// How many brackets the text opens and does not close. A bracket that closes one from before the text
/// does not count.
fn left_open(text: &str) -> usize {
    text.chars().fold(0, |open: usize, character| match character {
        '(' | '[' | '{' => open + 1,
        ')' | ']' | '}' => open.saturating_sub(1),
        _ => open,
    })
}

/// The model's answer made ready to insert: no fences, no repeated text before or after the cursor.
pub fn clean(answer: &str, line_before: &str, after: &str) -> String {
    let mut text = answer.to_string();
    // Code fences, if the model added them anyway.
    if let Some(rest) = text.trim_start().strip_prefix("```") {
        text = rest.split_once('\n').map(|(_, body)| body.to_string()).unwrap_or_default();
    }
    if let Some(index) = text.rfind("```") {
        if text[index..].trim() == "```" {
            text.truncate(index);
        }
    }
    text = text.replace("<CURSOR>", "");
    // A blank line ends a suggestion: one block of code at a time. This cannot be a stop sequence:
    // the API refuses stop sequences made only of whitespace. The first line may be empty, when
    // the suggestion starts on the next line.
    let mut offset = 0;
    for (index, line) in text.split_inclusive('\n').enumerate() {
        if index > 0 && line.trim().is_empty() {
            text.truncate(offset);
            break;
        }
        offset += line.len();
    }
    // The current line repeated from its start.
    let typed = line_before.trim_start();
    if !typed.is_empty() {
        if let Some(rest) = text.trim_start().strip_prefix(typed) {
            if text.trim_start().len() > typed.len() {
                text = rest.to_string();
            }
        }
    }
    let text = text.trim_end().to_string();
    // The end of the suggestion already follows the cursor (closing brackets, a semicolon...). A
    // bracket that closes one of the suggestion's own is not that: in `max(|)`, `a.size()` stays whole.
    let rest_of_line = after.lines().next().unwrap_or("").trim_end();
    if !rest_of_line.is_empty() {
        for length in (1..=rest_of_line.len().min(text.len())).rev() {
            if rest_of_line.is_char_boundary(length) && text.ends_with(&rest_of_line[..length]) && text.is_char_boundary(text.len() - length) {
                let kept = &text[..text.len() - length];
                if left_open(kept) <= left_open(&text) {
                    return kept.to_string();
                }
            }
        }
    }
    text
}

pub fn cost(usage: &Value, prices: Prices) -> (f64, u64, u64, u64, u64) {
    let read = |name: &str| usage[name].as_u64().unwrap_or(0);
    let (input, output, cache_read, cache_write) = (read("input_tokens"), read("output_tokens"), read("cache_read_input_tokens"), read("cache_creation_input_tokens"));
    let usd = (input as f64 * prices.input + cache_write as f64 * prices.input * CACHE_WRITE + cache_read as f64 * prices.input * CACHE_READ + output as f64 * prices.output) / 1_000_000.0;
    (usd, input, output, cache_read, cache_write)
}

/// Asks for a suggestion. None when the file must not be sent, nothing useful came back, or a
/// newer keystroke cancelled the call.
pub async fn complete(state: &InlineState, api_key: &str, prices: Prices, request: InlineRequest) -> Result<Option<InlineSuggestion>, String> {
    complete_at(state, MESSAGES_URL, api_key, prices, request).await
}

async fn complete_at(state: &InlineState, url: &str, api_key: &str, prices: Prices, request: InlineRequest) -> Result<Option<InlineSuggestion>, String> {
    let root = PathBuf::from(&request.project_root);
    if is_secret(&request.path) || state.ignored_by_git(&root, &request.path).await {
        return Ok(None);
    }
    let started = Instant::now();
    let body = body(&request);
    let (url, key) = (url.to_string(), api_key.to_string());
    let task = tokio::spawn(async move {
        let response = reqwest::Client::new()
            .post(url)
            .header("x-api-key", key)
            .header("anthropic-version", API_VERSION)
            .timeout(Duration::from_secs(20))
            .json(&body)
            .send()
            .await
            .map_err(|error| format!("Inline suggestion request failed: {error}"))?;
        let status = response.status();
        let value: Value = response.json().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            let message = value["error"]["message"].as_str().unwrap_or("unknown error");
            return Err(format!("Inline suggestions failed ({status}): {message}"));
        }
        Ok(value)
    });
    if let Ok(mut running) = state.running.lock() {
        running.insert(request.request_id.clone(), task.abort_handle());
    }
    let result = task.await;
    if let Ok(mut running) = state.running.lock() {
        running.remove(&request.request_id);
    }
    let value = match result {
        Ok(result) => result?,
        Err(error) if error.is_cancelled() => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let answer: String = value["content"].as_array().into_iter().flatten().filter_map(|block| block["text"].as_str()).collect();
    let (cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) = cost(&value["usage"], prices);
    let text = clean(&answer, &request.line_before, &request.after);
    Ok(Some(InlineSuggestion {
        text,
        cost_usd,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cache_write_tokens,
        milliseconds: started.elapsed().as_millis() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const PRICES: Prices = Prices { input: 0.10, output: 0.50 };

    fn request(path: &str, root: &Path) -> InlineRequest {
        InlineRequest {
            request_id: "1".into(),
            project_root: root.to_string_lossy().into_owned(),
            path: path.into(),
            language: "C++23".into(),
            before: "#include <vector>\n\nint sum(const std::vector<int>& values)\n{\n".into(),
            line_before: "    int total = ".into(),
            after: ";\n}\n".into(),
            symbols: "function sum".into(),
        }
    }

    /// A fake Messages API: records each body and answers after `delay`.
    async fn fake_api(answer: Value, delay: Duration) -> (String, Arc<Mutex<Vec<Value>>>) {
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let seen = bodies.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let (answer, seen) = (answer.clone(), seen.clone());
                tokio::spawn(async move {
                    let mut buffer = Vec::new();
                    let mut chunk = [0u8; 8192];
                    loop {
                        let read = socket.read(&mut chunk).await.unwrap_or(0);
                        if read == 0 {
                            break;
                        }
                        buffer.extend_from_slice(&chunk[..read]);
                        let text = String::from_utf8_lossy(&buffer).to_string();
                        if let Some((head, body)) = text.split_once("\r\n\r\n") {
                            let length = head.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length: ").map(|value| value.trim().parse::<usize>().unwrap())).unwrap_or(0);
                            if body.len() >= length {
                                seen.lock().unwrap().push(serde_json::from_str::<Value>(body).unwrap());
                                break;
                            }
                        }
                    }
                    tokio::time::sleep(delay).await;
                    let body = answer.to_string();
                    let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = socket.write_all(reply.as_bytes()).await;
                });
            }
        });
        (format!("http://{address}/v1/messages"), bodies)
    }

    fn answer(text: &str) -> Value {
        json!({ "content": [{ "type": "text", "text": text }], "usage": { "input_tokens": 40, "output_tokens": 8, "cache_creation_input_tokens": 600, "cache_read_input_tokens": 0 } })
    }

    #[tokio::test]
    async fn asks_haiku_with_the_cursor_marked_and_the_fixed_part_cached() {
        let root = std::env::temp_dir().join(format!("agentic_inline_{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let (url, bodies) = fake_api(answer("std::accumulate(values.begin(), values.end(), 0);"), Duration::ZERO).await;
        let state = InlineState::default();
        let suggestion = complete_at(&state, &url, "key", PRICES, request("src/sum.cpp", &root)).await.unwrap().unwrap();
        assert_eq!(suggestion.text, "std::accumulate(values.begin(), values.end(), 0)", "the ; after the cursor is not repeated");
        // 40 input + 600 written to the cache at 1.25x, 8 output.
        let expected = (40.0 * 0.10 + 600.0 * 0.10 * 1.25 + 8.0 * 0.50) / 1_000_000.0;
        assert!((suggestion.cost_usd - expected).abs() < 1e-12, "{}", suggestion.cost_usd);
        assert_eq!((suggestion.cache_write_tokens, suggestion.output_tokens), (600, 8));

        let sent = bodies.lock().unwrap()[0].clone();
        assert_eq!(sent["model"], MODEL);
        assert_eq!(sent["max_tokens"], MAX_TOKENS);
        // The API refuses whitespace-only stop sequences ("\n\n"); clean() cuts at a blank line instead.
        assert!(sent.get("stop_sequences").is_none());
        // Haiku 5.5 refuses temperature; it thinks unless told not to.
        assert!(sent.get("temperature").is_none());
        assert_eq!(sent["thinking"]["type"], "disabled");
        let content = sent["messages"][0]["content"].as_array().unwrap();
        assert_eq!(content[0]["cache_control"]["type"], "ephemeral");
        assert!(content[0]["text"].as_str().unwrap().contains("File: src/sum.cpp (C++23)") && content[0]["text"].as_str().unwrap().contains("function sum"));
        assert_eq!(content[1]["text"], "    int total = <CURSOR>;\n}\n\n```");
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn secrets_and_ignored_files_are_never_sent() {
        let root = std::env::temp_dir().join(format!("agentic_inline_private_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("build")).unwrap();
        let (url, bodies) = fake_api(answer("x"), Duration::ZERO).await;
        let state = InlineState::default();
        for path in [".env", "config/.env.local", "deploy/server.pem", "keys/id_rsa", "app.key"] {
            assert!(complete_at(&state, &url, "key", PRICES, request(path, &root)).await.unwrap().is_none(), "{path}");
        }
        if which::which("git").is_ok() {
            let init = std::process::Command::new("git").arg("init").arg("-q").current_dir(&root).status().unwrap();
            assert!(init.success());
            std::fs::write(root.join(".gitignore"), "build/\nsecret_notes.txt\n").unwrap();
            assert!(complete_at(&state, &url, "key", PRICES, request("build/generated.cpp", &root)).await.unwrap().is_none());
            assert!(complete_at(&state, &url, "key", PRICES, request("secret_notes.txt", &root)).await.unwrap().is_none());
            assert!(complete_at(&state, &url, "key", PRICES, request("src/main.cpp", &root)).await.unwrap().is_some());
            assert_eq!(bodies.lock().unwrap().len(), 1, "only the one allowed file reached the API");
        } else {
            assert!(bodies.lock().unwrap().is_empty());
        }
        assert!(!is_secret("src/keyboard.cpp") && !is_secret("environment.py") && is_secret("C:\\project\\.env"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn a_newer_keystroke_cancels_the_call() {
        let root = std::env::temp_dir();
        let (url, _) = fake_api(answer("late"), Duration::from_secs(5)).await;
        let state = Arc::new(InlineState::default());
        let waiting = {
            let state = state.clone();
            let request = request("src/a.cpp", &root);
            tokio::spawn(async move { complete_at(&state, &url, "key", PRICES, request).await })
        };
        tokio::time::sleep(Duration::from_millis(300)).await;
        let started = Instant::now();
        state.cancel("1");
        assert!(waiting.await.unwrap().unwrap().is_none());
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn answers_are_cleaned_for_insertion() {
        assert_eq!(clean("```cpp\nreturn total;\n```", "    ", "\n}"), "return total;");
        assert_eq!(clean("int total = 0;", "    int total = ", ""), "0;", "the repeated line is dropped");
        assert_eq!(clean("compute(a, b))", "    print(", ")"), "compute(a, b)", "only the overlap with the rest of the line");
        assert_eq!(clean("values[i]]", "x = ", "]"), "values[i]");
        assert_eq!(clean("a.size()", "std::max(", ")"), "a.size()", "its own closing bracket stays");
        assert_eq!(clean("a.size(), b.size())", "std::max(", ");"), "a.size(), b.size()");
        assert_eq!(clean("if(x)\n{\n    f();\n}", "", "}"), "if(x)\n{\n    f();\n}");
        assert_eq!(clean("   \n", "x", ""), "");
        assert_eq!(clean("total += value;\n}\n\nint main()\n{", "    ", ""), "total += value;\n}", "a blank line ends the suggestion");
        assert_eq!(clean("\n    return total;\n  \n}", "{", ""), "\n    return total;", "a suggestion may start on the next line");
        assert_eq!(clean("\n\nint main()", "}", ""), "", "nothing before the blank line");
        assert_eq!(clean("ă + ș", "", "ș"), "ă + ", "multi-byte text is cut at a character boundary");
    }
}
