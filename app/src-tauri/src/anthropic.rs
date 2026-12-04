//! Exact token counts from Anthropic's token counting endpoint (free to call).

use serde_json::{json, Value};

const COUNT_TOKENS_URL: &str = "https://api.anthropic.com/v1/messages/count_tokens";
const API_VERSION: &str = "2023-06-01";

/// Counts the prompt plus project memory (CLAUDE.md), sent as the system prompt.
/// The agent adds its own system prompt and tool definitions on top; the forecast accounts for that.
pub async fn count_tokens(api_key: &str, model: &str, prompt: &str, memory: &str) -> Result<u64, String> {
    let mut body = json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt }],
    });
    if !memory.trim().is_empty() {
        body["system"] = Value::String(memory.to_string());
    }

    let response = reqwest::Client::new()
        .post(COUNT_TOKENS_URL)
        .header("x-api-key", api_key)
        .header("anthropic-version", API_VERSION)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Token counting request failed: {error}"))?;

    let status = response.status();
    let value: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        let message = value["error"]["message"].as_str().unwrap_or("unknown error");
        return Err(format!("Token counting failed ({status}): {message}"));
    }
    value["input_tokens"]
        .as_u64()
        .ok_or_else(|| "Token counting response has no input_tokens".to_string())
}
