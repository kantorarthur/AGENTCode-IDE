//! "Sign in with ChatGPT" with plan usage, for open-source apps that run locally.
//! Protocol: https://developers.openai.com/siwc/token-sharing-open-source/sign-in
//!
//! The browser handles sign-in and consent; we listen on a 127.0.0.1 loopback port for
//! the redirect, exchange the code with PKCE, verify the ID token against OpenAI's JWKS,
//! and keep the credentials in a user-only file in the app's data folder.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub const PROVIDER: &str = "openai-chatgpt";
pub const APP_NAME: &str = "Agentic IDE";

const ISSUER: &str = "https://auth.openai.com";
const RESOURCE: &str = "https://api.openai.com/v1";
const SCOPES: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_USAGE_SCOPE: &str = "chatgpt.tokens.use.direct";
const DYNAMIC_CLIENT_ID: &str = "dynamic_agent_client";
const CALLBACK_PATH: &str = "/auth/callback";
const PREFERRED_PORT: u16 = 1455;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// Refresh a little before expiry, so a long agent run does not start with a token about to expire.
const REFRESH_MARGIN_SECONDS: u64 = 600;

#[derive(Serialize, Deserialize, Clone)]
pub struct Credentials {
    pub client_id: String,
    pub subject: String,
    pub email: Option<String>,
    pub id_token: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: u64,
    pub scopes: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub email: Option<String>,
    pub plan_usage: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub slug: String,
    pub display_name: String,
}

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    revocation_endpoint: Option<String>,
}

#[derive(Deserialize)]
struct IdClaims {
    sub: String,
    email: Option<String>,
    nonce: Option<String>,
    azp: Option<String>,
}

fn now_seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_secs()).unwrap_or(0)
}

fn random_value() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Constant-time comparison, so the state check does not leak how many bytes matched.
fn same_secret(left: &str, right: &str) -> bool {
    left.len() == right.len() && left.bytes().zip(right.bytes()).fold(0u8, |difference, (a, b)| difference | (a ^ b)) == 0
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

async fn discovery() -> Result<Discovery, String> {
    let response = http()
        .get(format!("{ISSUER}/.well-known/openid-configuration"))
        .send()
        .await
        .map_err(|error| format!("Cannot reach ChatGPT sign-in: {error}"))?;
    let config: Discovery = response.json().await.map_err(|_| "ChatGPT sign-in configuration is invalid".to_string())?;

    let endpoints = [&config.authorization_endpoint, &config.token_endpoint, &config.jwks_uri];
    let trusted = config.issuer == ISSUER
        && endpoints.iter().all(|endpoint| endpoint.starts_with(&format!("{ISSUER}/")))
        && config.revocation_endpoint.as_ref().is_none_or(|endpoint| endpoint.starts_with(&format!("{ISSUER}/")));
    if !trusted {
        return Err("ChatGPT sign-in configuration could not be verified".to_string());
    }
    Ok(config)
}

// ---------- storage ----------

pub struct Store {
    directory: PathBuf,
}

impl Store {
    pub fn new(app_data: &Path) -> Self {
        Self { directory: app_data.join("chatgpt") }
    }

    fn credentials_path(&self) -> PathBuf {
        self.directory.join("credentials.json")
    }

    /// Writes to a temporary file and renames it, so a crash never leaves half a file.
    async fn write_private(&self, name: &str, content: &[u8]) -> Result<(), String> {
        tokio::fs::create_dir_all(&self.directory).await.map_err(|error| error.to_string())?;
        let target = self.directory.join(name);
        let temporary = self.directory.join(format!("{name}.tmp"));
        tokio::fs::write(&temporary, content).await.map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o600))
                .await
                .map_err(|error| error.to_string())?;
        }
        tokio::fs::rename(&temporary, &target).await.map_err(|error| error.to_string())
    }

    pub async fn load(&self) -> Option<Credentials> {
        let text = tokio::fs::read_to_string(self.credentials_path()).await.ok()?;
        serde_json::from_str(&text).ok()
    }

    async fn save(&self, credentials: &Credentials) -> Result<(), String> {
        let text = serde_json::to_vec_pretty(credentials).map_err(|error| error.to_string())?;
        self.write_private("credentials.json", &text).await
    }

    async fn clear(&self) {
        let _ = tokio::fs::remove_file(self.credentials_path()).await;
    }

    /// One random host id per installation: urn:uuid:<v4>.
    async fn host_id(&self) -> Result<String, String> {
        let path = self.directory.join("host.json");
        if let Ok(text) = tokio::fs::read_to_string(&path).await {
            if let Some(id) = serde_json::from_str::<Value>(&text).ok().and_then(|value| value["host_id"].as_str().map(str::to_string)) {
                return Ok(id);
            }
        }
        let id = format!("urn:uuid:{}", uuid::Uuid::new_v4());
        self.write_private("host.json", serde_json::json!({ "host_id": id }).to_string().as_bytes()).await?;
        Ok(id)
    }
}

// ---------- ID token ----------

async fn verify_id_token(config: &Discovery, id_token: &str, client_id: &str, nonce: Option<&str>) -> Result<IdClaims, String> {
    let invalid = || "The ChatGPT identity could not be verified. Please sign in again.".to_string();
    let header = decode_header(id_token).map_err(|_| invalid())?;
    let kid = header.kid.ok_or_else(invalid)?;

    let keys: JwkSet = http()
        .get(&config.jwks_uri)
        .send()
        .await
        .map_err(|_| "ChatGPT identity verification is temporarily unavailable".to_string())?
        .json()
        .await
        .map_err(|_| "ChatGPT identity verification is temporarily unavailable".to_string())?;
    let key = keys.find(&kid).ok_or_else(invalid)?;
    let decoding_key = DecodingKey::from_jwk(key).map_err(|_| invalid())?;

    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[client_id]);
    validation.set_required_spec_claims(&["iss", "aud", "exp", "sub"]);
    validation.leeway = 5;

    let claims = decode::<IdClaims>(id_token, &decoding_key, &validation).map_err(|_| invalid())?.claims;
    let nonce_matches = nonce.is_none_or(|expected| claims.nonce.as_deref() == Some(expected));
    let authorized_party_matches = claims.azp.as_deref().is_none_or(|party| party == client_id);
    if claims.sub.is_empty() || !nonce_matches || !authorized_party_matches {
        return Err(invalid());
    }
    Ok(claims)
}

// ---------- token endpoint ----------

struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_in: u64,
    scopes: Vec<String>,
}

async fn token_request(config: &Discovery, form: &[(&str, &str)], previous_scopes: Option<&[String]>) -> Result<TokenResponse, String> {
    let response = http()
        .post(&config.token_endpoint)
        .header("accept", "application/json")
        .form(form)
        .send()
        .await
        .map_err(|error| format!("Cannot reach ChatGPT: {error}"))?;
    let status = response.status();
    let data: Value = response.json().await.map_err(|_| "ChatGPT returned an invalid token response".to_string())?;
    if !status.is_success() {
        let code = data["error"].as_str().unwrap_or("unknown_error");
        return Err(if code == "invalid_grant" {
            "Your ChatGPT connection has expired. Sign in again.".to_string()
        } else {
            format!("ChatGPT sign-in failed ({code})")
        });
    }

    let access_token = data["access_token"].as_str().filter(|token| !token.is_empty()).ok_or("ChatGPT returned no access token")?;
    let token_type_ok = data["token_type"].as_str().is_some_and(|kind| kind.eq_ignore_ascii_case("bearer"));
    let expires_in = data["expires_in"].as_u64().filter(|seconds| *seconds > 0);
    let (true, Some(expires_in)) = (token_type_ok, expires_in) else {
        return Err("ChatGPT returned incomplete credentials".to_string());
    };
    // A refresh may omit scope when it did not change.
    let scopes: Vec<String> = match (data["scope"].as_str(), previous_scopes) {
        (Some(scope), _) => scope.split_whitespace().map(str::to_string).collect(),
        (None, Some(previous)) => previous.to_vec(),
        (None, None) => return Err("ChatGPT did not confirm the granted permissions".to_string()),
    };

    Ok(TokenResponse {
        access_token: access_token.to_string(),
        refresh_token: data["refresh_token"].as_str().map(str::to_string),
        id_token: data["id_token"].as_str().map(str::to_string),
        expires_in,
        scopes,
    })
}

// ---------- loopback callback ----------

struct Callback {
    code: String,
    client_id: Option<String>,
}

fn query_value(query: &str, key: &str) -> Vec<String> {
    url::form_urlencoded::parse(query.as_bytes())
        .filter(|(name, _)| name == key)
        .map(|(_, value)| value.into_owned())
        .collect()
}

const CALLBACK_PAGE: &str = "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Return to Agentic IDE</title>\
<style>body{font:17px system-ui;max-width:32rem;margin:18vh auto;padding:24px;color:#202123}h1{font-size:26px}</style>\
<h1>Return to Agentic IDE</h1><p>The app is finishing your ChatGPT connection. You can close this tab.</p></html>";

/// Serves requests until one carries the expected state on the callback path.
async fn wait_for_callback(listener: TcpListener, port: u16, state: &str) -> Result<Callback, String> {
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|error| error.to_string())?;
        let mut buffer = vec![0u8; 8192];
        let read = match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buffer)).await {
            Ok(Ok(read)) => read,
            _ => continue,
        };
        let request = String::from_utf8_lossy(&buffer[..read]).into_owned();
        let target = request.lines().next().and_then(|line| line.strip_prefix("GET ")).and_then(|rest| rest.split(' ').next()).unwrap_or("");
        let host_ok = request.lines().any(|line| line.eq_ignore_ascii_case(&format!("host: 127.0.0.1:{port}")));
        let (path, query) = target.split_once('?').unwrap_or((target, ""));

        let states = query_value(query, "state");
        let valid = host_ok && path == CALLBACK_PATH && states.len() == 1 && same_secret(&states[0], state);
        if !valid {
            // Unrelated requests (favicon, other tabs) must not end the sign-in.
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            continue;
        }

        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{CALLBACK_PAGE}",
            CALLBACK_PAGE.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;

        if let Some(error) = query_value(query, "error").first() {
            return Err(if error == "access_denied" {
                "ChatGPT sign-in was cancelled.".to_string()
            } else {
                format!("ChatGPT sign-in failed ({error})")
            });
        }
        let codes = query_value(query, "code");
        let client_ids = query_value(query, "client_id");
        if codes.len() != 1 || client_ids.len() > 1 {
            return Err("ChatGPT did not complete app registration. Please try again.".to_string());
        }
        return Ok(Callback {
            code: codes[0].clone(),
            client_id: client_ids.first().cloned(),
        });
    }
}

fn valid_client_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id != DYNAMIC_CLIENT_ID
        && id.chars().all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-')
}

// ---------- public API ----------

pub async fn sign_in(store: &Store, open_browser: impl FnOnce(&str) -> Result<(), String>) -> Result<Status, String> {
    let config = discovery().await?;
    let previous = store.load().await;
    let host_id = store.host_id().await?;

    let state = random_value();
    let nonce = random_value();
    let verifier = random_value();

    let listener = match TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind(("127.0.0.1", 0)).await.map_err(|error| format!("Cannot open the sign-in port: {error}"))?,
    };
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");

    let saved_client_id = previous.as_ref().map(|credentials| credentials.client_id.clone());
    let mut authorization = url::Url::parse(&config.authorization_endpoint).map_err(|error| error.to_string())?;
    {
        let mut query = authorization.query_pairs_mut();
        query
            .append_pair("client_id", saved_client_id.as_deref().unwrap_or(DYNAMIC_CLIENT_ID))
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("scope", SCOPES)
            .append_pair("resource", RESOURCE)
            .append_pair("state", &state)
            .append_pair("nonce", &nonce)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &pkce_challenge(&verifier))
            .append_pair("ext_agent_host_id", &host_id);
        if saved_client_id.is_none() {
            query.append_pair("agent_name_hint", APP_NAME);
        }
        if let Some(email) = previous.as_ref().and_then(|credentials| credentials.email.as_deref()) {
            query.append_pair("login_hint", email);
        }
    }

    open_browser(authorization.as_str())?;
    let callback = tokio::time::timeout(SIGN_IN_TIMEOUT, wait_for_callback(listener, port, &state))
        .await
        .map_err(|_| "ChatGPT sign-in timed out. Please try again.".to_string())??;

    // On reauthorization the callback may omit client_id; it must never change it.
    let client_id = match (callback.client_id, saved_client_id) {
        (Some(returned), Some(saved)) if returned != saved => return Err("ChatGPT returned a different app registration. Please try again.".to_string()),
        (Some(returned), _) => returned,
        (None, Some(saved)) => saved,
        (None, None) => return Err("ChatGPT did not complete app registration. Please try again.".to_string()),
    };
    if !valid_client_id(&client_id) {
        return Err("ChatGPT did not complete app registration. Please try again.".to_string());
    }

    let tokens = token_request(
        &config,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", &client_id),
            ("code", &callback.code),
            ("code_verifier", &verifier),
            ("redirect_uri", &redirect_uri),
            ("resource", RESOURCE),
        ],
        None,
    )
    .await?;
    let id_token = tokens.id_token.ok_or("ChatGPT did not return a verifiable identity")?;
    let claims = verify_id_token(&config, &id_token, &client_id, Some(&nonce)).await?;
    if let Some(previous) = &previous {
        if previous.subject != claims.sub {
            return Err("This is a different ChatGPT account. Sign out first, then sign in with the new account.".to_string());
        }
    }

    let credentials = Credentials {
        client_id,
        subject: claims.sub,
        email: claims.email,
        id_token,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: now_seconds() + tokens.expires_in,
        scopes: tokens.scopes,
    };
    store.save(&credentials).await?;
    Ok(status_of(Some(&credentials)))
}

pub fn status_of(credentials: Option<&Credentials>) -> Status {
    Status {
        connected: credentials.is_some(),
        email: credentials.and_then(|credentials| credentials.email.clone()),
        plan_usage: credentials.is_some_and(|credentials| credentials.scopes.iter().any(|scope| scope == PLAN_USAGE_SCOPE)),
    }
}

/// Returns a valid access token with plan usage, refreshing (and rotating the refresh token) when needed.
pub async fn access_token(store: &Store) -> Result<String, String> {
    let credentials = store.load().await.ok_or("Sign in with ChatGPT in Settings first")?;
    if !credentials.scopes.iter().any(|scope| scope == PLAN_USAGE_SCOPE) {
        return Err("ChatGPT plan usage was not allowed for this app. Sign in again and allow it.".to_string());
    }
    if credentials.expires_at > now_seconds() + REFRESH_MARGIN_SECONDS {
        return Ok(credentials.access_token);
    }

    let refresh_token = credentials.refresh_token.clone().ok_or("Your ChatGPT connection has expired. Sign in again.")?;
    let config = discovery().await?;
    let tokens = token_request(
        &config,
        &[
            ("grant_type", "refresh_token"),
            ("client_id", &credentials.client_id),
            ("refresh_token", &refresh_token),
            ("resource", RESOURCE),
        ],
        Some(&credentials.scopes),
    )
    .await?;

    let mut updated = credentials.clone();
    if let Some(id_token) = tokens.id_token {
        let claims = verify_id_token(&config, &id_token, &credentials.client_id, None).await?;
        if claims.sub != credentials.subject {
            return Err("The refreshed ChatGPT identity does not match. Sign in again.".to_string());
        }
        updated.id_token = id_token;
    }
    // Access token, expiry, scopes and the rotating refresh token are replaced together.
    updated.access_token = tokens.access_token;
    updated.expires_at = now_seconds() + tokens.expires_in;
    updated.scopes = tokens.scopes;
    if tokens.refresh_token.is_some() {
        updated.refresh_token = tokens.refresh_token;
    }
    store.save(&updated).await?;
    Ok(updated.access_token)
}

/// Removes local credentials and revokes the refresh token when the server offers revocation.
pub async fn sign_out(store: &Store) -> Result<(), String> {
    let credentials = store.load().await;
    store.clear().await;
    let Some(credentials) = credentials else {
        return Ok(());
    };
    let Some(refresh_token) = credentials.refresh_token else {
        return Ok(());
    };
    let revoked = match discovery().await.ok().and_then(|config| config.revocation_endpoint) {
        Some(endpoint) => http()
            .post(endpoint)
            .form(&[("token", refresh_token.as_str()), ("token_type_hint", "refresh_token"), ("client_id", credentials.client_id.as_str())])
            .send()
            .await
            .is_ok_and(|response| response.status().is_success()),
        None => false,
    };
    if revoked {
        Ok(())
    } else {
        Err("Signed out on this computer, but the remote session could not be revoked. Disconnect the app in ChatGPT settings.".to_string())
    }
}

/// Models available to this ChatGPT plan.
pub async fn list_models(access_token: &str) -> Result<Vec<Model>, String> {
    let response = http()
        .get(format!("{RESOURCE}/models"))
        .bearer_auth(access_token)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("Cannot reach ChatGPT: {error}"))?;
    let status = response.status();
    let body: Value = response.json().await.map_err(|_| "ChatGPT returned an invalid model list".to_string())?;
    if !status.is_success() {
        return Err(format!("Cannot list ChatGPT models ({status})"));
    }
    let models = body["models"].as_array().ok_or("ChatGPT returned an unexpected model list")?;
    Ok(models
        .iter()
        .filter(|model| model["visibility"].as_str() == Some("list"))
        .filter_map(|model| {
            Some(Model {
                slug: model["slug"].as_str()?.to_string(),
                display_name: model["display_name"].as_str()?.to_string(),
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_rfc_7636_example() {
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn client_ids_are_validated() {
        assert!(valid_client_id("oaiapp_abc-123"));
        assert!(!valid_client_id(DYNAMIC_CLIENT_ID));
        assert!(!valid_client_id("bad id"));
        assert!(!valid_client_id(""));
    }

    #[test]
    fn secrets_compare_exactly() {
        assert!(same_secret("abc", "abc"));
        assert!(!same_secret("abc", "abd"));
        assert!(!same_secret("abc", "ab"));
    }

    #[tokio::test]
    async fn callback_listener_ignores_unrelated_requests() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiting = tokio::spawn(async move { wait_for_callback(listener, port, "expected-state").await });

        let send = |path: String| async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            stream
                .write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes())
                .await
                .unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response).await;
            response
        };

        assert!(send("/favicon.ico".to_string()).await.starts_with("HTTP/1.1 404"));
        assert!(send(format!("{CALLBACK_PATH}?state=wrong&code=x")).await.starts_with("HTTP/1.1 404"));
        assert!(send(format!("{CALLBACK_PATH}?state=expected-state&code=the-code&client_id=oaiapp_1")).await.starts_with("HTTP/1.1 200"));

        let callback = waiting.await.unwrap().unwrap();
        assert_eq!(callback.code, "the-code");
        assert_eq!(callback.client_id.as_deref(), Some("oaiapp_1"));
    }
}
