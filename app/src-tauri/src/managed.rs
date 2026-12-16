//! Language servers AGENTCode installs itself, into the user's data folder
//! (%LOCALAPPDATA%\agentic-ide\tools on Windows), never into the project or the system:
//! - clangd and rust-analyzer: release files from GitHub, checked against their SHA-256;
//! - basedpyright (Python): from PyPI into a private virtual environment, pip checking every file
//!   against the hashes PyPI publishes;
//! - gopls (Go): built by the user's Go, which checks modules against Go's checksum database;
//! - jdtls (Java): Eclipse's snapshot archive.
//!
//! The debuggers that are not part of a compiler install the same way: debugpy (Python) from
//! PyPI, delve (Go) with `go install`.
//!
//! A server the user installed themselves always wins: these are used only when it is missing.
//!
//! Each install goes to a new folder, tools/<tool>/<version>-<stamp>. tools/<tool>/installed.json
//! names the folder in use and changes only once the new one is complete, so a failed or
//! interrupted install leaves the previous one working.

use crate::lsp::LspEvents;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const JDTLS: &str = "jdtls";
const JDTLS_URL: &str = "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz";
/// JDT LS runs on Java 21 or newer (it still compiles projects for older Java versions).
pub const JDTLS_JAVA: u32 = 21;
pub const JAVA_HINT: &str = "Java 21 or newer: winget install --id EclipseAdoptium.Temurin.21.JDK -e";
/// basedpyright needs this Python or newer to install.
const PYTHON_MINIMUM: (u32, u32) = (3, 10);
const UPDATE_CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Clone, Copy)]
enum Source {
    /// A file attached to a GitHub release.
    GitHub { repo: &'static str },
    /// A Python package, with at most one dependency, installed into its own virtual environment.
    /// An empty `script` means the environment's Python is the program (`python -m package`).
    PyPi { package: &'static str, script: &'static str, dependency: &'static str, dependency_version: &'static str },
    /// A command of a Go module, built with `go install`.
    Go { module: &'static str, command: &'static str },
    /// Eclipse's jdtls snapshot.
    Eclipse,
    /// A program published on npm as one package per platform (`<package>-windows-x64`...), the
    /// way Bun-built tools ship: the platform's package holds the program, no Node needed.
    /// `binary` is the program's path in the package, without ".exe".
    Npm { package: &'static str, binary: &'static str },
}

/// A language server AGENTCode can install, at the version tested with this release.
pub struct ManagedTool {
    pub name: &'static str,
    pub version: &'static str,
    source: Source,
    size: &'static str,
    /// SHA-256 of the tested version's release files. Other versions use the hash the source publishes.
    pinned: &'static [(&'static str, &'static str)],
}

const TOOLS: &[ManagedTool] = &[
    ManagedTool {
        name: "clangd",
        version: "23.1.0",
        source: Source::GitHub { repo: "clangd/clangd" },
        size: "about 30 MB",
        pinned: &[
            ("clangd-windows-23.1.0.zip", "23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810"),
            ("clangd-mac-23.1.0.zip", "1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253"),
            ("clangd-linux-23.1.0.zip", "e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd"),
        ],
    },
    ManagedTool {
        name: "rust-analyzer",
        version: "2026-11-30",
        source: Source::GitHub { repo: "rust-lang/rust-analyzer" },
        size: "about 18 MB",
        pinned: &[
            ("rust-analyzer-x86_64-pc-windows-msvc.zip", "54c1103bd2e9fa94a9814aebd053f0dd9a80a3b260830e5333ce448cbfc18a61"),
            ("rust-analyzer-aarch64-pc-windows-msvc.zip", "07abc1db32bb3886c4c46a25f2cdb7a126ea13c7cb6c13b37bc8ea53f698c67b"),
            ("rust-analyzer-x86_64-unknown-linux-gnu.gz", "15adb90cfe2abc96b96806de31f644e3230cc47e632c3da9af1912d0f53f1ba7"),
            ("rust-analyzer-aarch64-unknown-linux-gnu.gz", "963b8bbe50952e433ac93d9158050605b6453953aa8ad729d1b6d2930f644fc7"),
            ("rust-analyzer-x86_64-apple-darwin.gz", "99e52ed45f12012fd008b3060c03613aecf27088fcf7f7cad40fcd6a6b675e41"),
            ("rust-analyzer-aarch64-apple-darwin.gz", "117f70bf115bb3a280606e1b38d72ebf3782c8ba47d1ed1c71c58d302c2f047a"),
        ],
    },
    ManagedTool {
        name: "basedpyright-langserver",
        version: "1.40.2",
        source: Source::PyPi { package: "basedpyright", script: "basedpyright-langserver", dependency: "nodejs-wheel-binaries", dependency_version: "24.19.0" },
        size: "about 70 MB",
        pinned: &[],
    },
    ManagedTool { name: "gopls", version: "0.24.0", source: Source::Go { module: "golang.org/x/tools/gopls", command: "golang.org/x/tools/gopls" }, size: "", pinned: &[] },
    ManagedTool {
        name: "debugpy",
        version: "1.8.22",
        source: Source::PyPi { package: "debugpy", script: "", dependency: "", dependency_version: "" },
        size: "about 5 MB",
        pinned: &[],
    },
    ManagedTool { name: "dlv", version: "1.27.2", source: Source::Go { module: "github.com/go-delve/delve", command: "github.com/go-delve/delve/cmd/dlv" }, size: "", pinned: &[] },
    ManagedTool { name: JDTLS, version: "latest", source: Source::Eclipse, size: "about 50 MB", pinned: &[] },
    // Backlog.md's command, for Tasks and pull requests. Pinned: npm's sha512 integrity of each
    // platform's package.
    ManagedTool {
        name: "backlog",
        version: "1.57.4",
        source: Source::Npm { package: "backlog.md", binary: "backlog" },
        size: "about 120 MB",
        pinned: &[
            ("windows-x64", "sha512-t8g/hmweO92R2dZvtjxqsTSExkoFMQ8+Rbffnb6GBI7fWUZ5NO8HofMmKUCWQtiDVhuUtyyBRhAVs7A2VqUppQ=="),
            ("windows-arm64", "sha512-txS56lZ9aRRLBVcCiIT4nm/QdFiGNjSZAM8cAyGNzHQrcBIRkMGJkKDhlW1ETLN2Nnosv+UZzWHO+oQEgVn55A=="),
            ("darwin-x64", "sha512-/YeaB1WzsZYVJw/2FYvGtxkRf0bG16RSoNCO784Qv/cnp4DWssDuQYjey0HSPvrEsWcocQwDHrWg9P6JzXlYlg=="),
            ("darwin-arm64", "sha512-roYON7NIWMLnVzxIMG8O7A9E5nx9Sk7VINQ2fdlNsOoYW2I9ykQfwvptWwSa7z5Q6odLSPZT77VXNRJkeq2gfg=="),
            ("linux-x64", "sha512-HngZXajSA83Fmzg32J+U18t1h/xcCkWur2x5g3HPlOHFATveXJFbpP2vXiP8lYvV/MGrfkzpxuI9+phFlhRTkg=="),
            ("linux-arm64", "sha512-nO865UkuU/pDlKA+e0Jj4dEnKps8zOHaZCS1sJe6YyTx41a0jSxU+URqiKSveDFLqgqFeTIDSCNBlTDWjVDgaw=="),
        ],
    },
    // OpenCode, the open-source agent that runs Gemini, OpenRouter, DeepSeek and Mistral models.
    // Pinned the same way.
    ManagedTool {
        name: "opencode",
        version: "1.19.6",
        source: Source::Npm { package: "opencode", binary: "bin/opencode" },
        size: "about 80 MB",
        pinned: &[
            ("windows-x64", "sha512-qCh34hNhX4yaNmOfXZXjxbai5Y/HXgTgWKaTk/5TfDEAs+0QWr9OFiebJU/J3tvZnCLktjsEMAXJsoYwKI2mxg=="),
            ("windows-arm64", "sha512-vs0YKh09rQyDcr5bro3WL3MewGVT5EuPr990RtJFMk7o1fmUeGHAMlpMn42m50GsQpBEjRhG6JWbP5QEp7Mpvw=="),
            ("darwin-x64", "sha512-70AIcsjh9ywsh+cuRmSkMziKm/doJ0u9J/5BvU/ZCBpRYPWlKupGNWFRNua3xfjMqSjGuAmbQI2HjFpN+1OPyg=="),
            ("darwin-arm64", "sha512-GZjEsOTlr/e8fUF+lsFtTJGNIyHfUZcN9+iN6uXAbsH6t1PJABZrWE+5Lu2raX7g/EUXXCCB9NJ9L0AyMcWkKA=="),
            ("linux-x64", "sha512-SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A=="),
            ("linux-arm64", "sha512-WnlZe6BgxKMeauniWrfiKNSq2tkz4FGwAdsBMeN5WPwsxURVu6Qm2eQuv1SvmJYGEmNKxyVfX3m1worvcP+c9Q=="),
        ],
    },
];

pub fn tool(name: &str) -> Option<&'static ManagedTool> {
    TOOLS.iter().find(|tool| tool.name == name)
}

/// AGENTCode can install `name` on this computer.
pub fn can_install(name: &str) -> bool {
    match tool(name).map(|tool| tool.source) {
        Some(Source::GitHub { .. }) => github_asset(name, "0").is_some(),
        Some(Source::Npm { .. }) => npm_platform().is_some(),
        Some(_) => true,
        None => false,
    }
}

/// One line for the UI: what Install does.
pub fn install_hint(name: &str) -> Option<String> {
    let tool = tool(name)?;
    Some(match tool.source {
        Source::GitHub { .. } => format!("Install downloads {name} {} for AGENTCode ({})", tool.version, tool.size),
        Source::PyPi { package, .. } => format!(
            "Install puts {package} {} in AGENTCode's own Python environment ({}). It needs Python {}.{} or newer",
            tool.version, tool.size, PYTHON_MINIMUM.0, PYTHON_MINIMUM.1
        ),
        Source::Go { .. } => format!("Install builds {name} v{} with your Go. It needs Go: winget install --id GoLang.Go -e", tool.version),
        Source::Eclipse => format!("Install downloads it for AGENTCode ({}). It runs on {JAVA_HINT}", tool.size),
        Source::Npm { package, .. } => format!("Install downloads {package} {} for AGENTCode ({})", tool.version, tool.size),
    })
}

pub fn tools_directory() -> PathBuf {
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
    } else if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".local/share"))
    };
    base.join("agentic-ide").join("tools")
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

fn executable(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

// ---------------------------------------------------------------------------------------------
// What is installed

/// tools/<tool>/installed.json
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Record {
    version: String,
    /// The folder under tools/<tool> that holds this version.
    folder: String,
    /// The program, relative to that folder.
    binary: String,
}

fn read_record(tools: &Path, name: &str) -> Option<Record> {
    let text = std::fs::read_to_string(tools.join(name).join("installed.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// A server AGENTCode installed: its version and program.
#[derive(Clone, Debug, PartialEq)]
pub struct Installed {
    pub version: String,
    pub binary: PathBuf,
}

fn installed_in(tools: &Path, name: &str) -> Option<Installed> {
    if name == JDTLS {
        let home = jdtls_home_in(tools)?;
        return Some(Installed { version: jdtls_core_version(&home).unwrap_or_else(|| "snapshot".to_string()), binary: home });
    }
    let record = read_record(tools, name)?;
    let binary = tools.join(name).join(&record.folder).join(&record.binary);
    binary.is_file().then_some(Installed { version: record.version, binary })
}

/// The copy of `name` AGENTCode installed, if any. For jdtls, `binary` is its folder.
pub fn installed(name: &str) -> Option<Installed> {
    installed_in(&tools_directory(), name)
}

/// True for a program inside the tools folder.
pub fn is_managed_path(path: &Path) -> bool {
    path.starts_with(tools_directory())
}

/// "23.1.0 · installed by AGENTCode", for the toolchain list.
pub fn version_label(name: &str) -> Option<String> {
    let installed = installed(name)?;
    let shown = match name {
        JDTLS => format!("JDT LS {}", installed.version),
        "gopls" | "dlv" => format!("{name} v{}", installed.version),
        _ => format!("{} {}", name.trim_end_matches("-langserver"), installed.version),
    };
    Some(format!("{shown} · installed by AGENTCode"))
}

fn stamp() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0)
}

/// Points installed.json at `record`, then deletes the other versions. Ones still in use (a
/// running server on Windows) stay until the next install or removal.
fn commit(tools: &Path, name: &str, record: &Record) -> Result<(), String> {
    let folder = tools.join(name);
    let temporary = folder.join("installed.json.new");
    std::fs::write(&temporary, serde_json::to_vec_pretty(record).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, folder.join("installed.json")).map_err(|error| format!("Cannot record the install: {error}"))?;
    for entry in std::fs::read_dir(&folder).into_iter().flatten().filter_map(Result::ok) {
        let path = entry.path();
        if path.is_dir() && entry.file_name().to_string_lossy() != record.folder {
            let _ = std::fs::remove_dir_all(path);
        }
    }
    Ok(())
}

/// Deletes everything AGENTCode installed for `name`.
pub fn remove(name: &str) -> Result<(), String> {
    remove_in(&tools_directory(), name)
}

fn remove_in(tools: &Path, name: &str) -> Result<(), String> {
    if tool(name).is_none() {
        return Err(format!("AGENTCode did not install {name}"));
    }
    let folder = tools.join(name);
    if !folder.exists() {
        return Ok(());
    }
    // Without installed.json nothing uses the folder any more, even if deleting it fails halfway.
    let _ = std::fs::remove_file(folder.join("installed.json"));
    if name == JDTLS {
        let _ = std::fs::remove_dir_all(tools.join("jdtls-configuration"));
    }
    std::fs::remove_dir_all(&folder).map_err(|error| format!("Cannot delete {}: {error}. Close what uses it and try again.", folder.display()))
}

// ---------------------------------------------------------------------------------------------
// Downloads

/// Where downloads come from; tests point them at a local server.
#[derive(Clone)]
pub struct Endpoints {
    github: String,
    github_api: String,
    pypi: String,
    go_proxy: String,
    eclipse: String,
    npm: String,
    /// Programs used to install; found on PATH when None.
    python: Option<PathBuf>,
    go: Option<PathBuf>,
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints {
            github: "https://github.com".to_string(),
            github_api: "https://api.github.com".to_string(),
            pypi: "https://pypi.org".to_string(),
            go_proxy: "https://proxy.golang.org".to_string(),
            eclipse: JDTLS_URL.to_string(),
            npm: "https://registry.npmjs.org".to_string(),
            python: None,
            go: None,
        }
    }
}

fn http() -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).user_agent(concat!("agentic-ide/", env!("AGENTCODE_VERSION")));
    // Behind a company proxy that inspects HTTPS, its certificate authority is named the usual way.
    if let Some(bundle) = std::env::var_os("SSL_CERT_FILE").and_then(|file| std::fs::read(file).ok()) {
        for certificate in reqwest::Certificate::from_pem_bundle(&bundle).unwrap_or_default() {
            builder = builder.add_root_certificate(certificate);
        }
    }
    builder.build().map_err(|error| error.to_string())
}

async fn get_json(url: &str) -> Result<Value, String> {
    let response = http()?
        .get(url)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("Cannot reach {url}: {error}"))?;
    response.json().await.map_err(|error| format!("Unexpected answer from {url}: {error}"))
}

fn emit_progress(events: &Arc<dyn LspEvents>, tool: &str, phase: &str, percent: Option<u64>, message: &str) {
    events.emit("tool-install", json!({ "tool": tool, "phase": phase, "percent": percent, "message": message }));
}

/// Downloads `url` into `file`, reporting progress; returns the file's SHA-256 in hex.
async fn download(url: &str, file: &Path, events: &Arc<dyn LspEvents>, tool: &str) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let mut response = http()?.get(url).send().await.and_then(|response| response.error_for_status()).map_err(|error| format!("Cannot download {url}: {error}"))?;
    let total = response.content_length();
    let mut output = tokio::fs::File::create(file).await.map_err(|error| error.to_string())?;
    let mut hasher = Sha256::new();
    let mut received = 0u64;
    let mut reported = None;
    loop {
        let chunk = tokio::time::timeout(Duration::from_secs(60), response.chunk())
            .await
            .map_err(|_| "The download stalled for a minute".to_string())?
            .map_err(|error| format!("The download was cut off: {error}"))?;
        let Some(chunk) = chunk else { break };
        output.write_all(&chunk).await.map_err(|error| error.to_string())?;
        hasher.update(&chunk);
        received += chunk.len() as u64;
        let percent = total.filter(|total| *total > 0).map(|total| received * 100 / total);
        if percent != reported {
            reported = percent;
            emit_progress(events, tool, "downloading", percent, "");
        }
    }
    output.flush().await.map_err(|error| error.to_string())?;
    if total.is_some_and(|total| received < total) {
        return Err("The download was cut off".to_string());
    }
    Ok(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Installs `name` (the tested version when `version` is None) and reports progress as
/// "tool-install" events: downloading, unpacking or installing, then done or failed.
pub async fn install(name: &str, version: Option<&str>, events: Arc<dyn LspEvents>) -> Result<(), String> {
    install_with(&tools_directory(), &Endpoints::default(), name, version, events).await
}

async fn install_with(tools: &Path, endpoints: &Endpoints, name: &str, version: Option<&str>, events: Arc<dyn LspEvents>) -> Result<(), String> {
    let spec = tool(name).ok_or_else(|| format!("AGENTCode does not install {name}"))?;
    let version = version.unwrap_or(spec.version);
    std::fs::create_dir_all(tools.join(name)).map_err(|error| error.to_string())?;
    let result = match spec.source {
        Source::GitHub { repo } => install_github(tools, endpoints, spec, repo, version, &events).await,
        Source::PyPi { package, script, dependency, dependency_version } => {
            install_pypi(tools, endpoints, spec, (package, script, dependency, dependency_version), version, &events).await
        }
        Source::Go { command, .. } => install_go(tools, endpoints, spec, command, version, &events).await,
        Source::Eclipse => install_jdtls(&endpoints.eclipse, tools, &events).await,
        Source::Npm { package, binary } => install_npm(tools, endpoints, spec, package, binary, version, &events).await,
    };
    match &result {
        Ok(()) => {
            let message = if name == JDTLS && find_java(JDTLS_JAVA).is_none() { format!("Installed. It also needs {JAVA_HINT}") } else { String::new() };
            emit_progress(&events, name, "done", Some(100), &message);
        }
        Err(error) => emit_progress(&events, name, "failed", None, error),
    }
    result
}

/// The release file for this computer, e.g. "clangd-windows-23.1.0.zip".
fn github_asset(name: &str, version: &str) -> Option<String> {
    let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
    match name {
        // One Windows build (x86-64, also run by ARM Windows) and one universal macOS build.
        "clangd" => {
            let system = match (os, arch) {
                ("windows", _) => "windows",
                ("macos", _) => "mac",
                ("linux", "x86_64") => "linux",
                _ => return None,
            };
            Some(format!("clangd-{system}-{version}.zip"))
        }
        "rust-analyzer" => {
            let target = match (os, arch) {
                ("windows", "x86_64") => "x86_64-pc-windows-msvc.zip",
                ("windows", "aarch64") => "aarch64-pc-windows-msvc.zip",
                ("linux", "x86_64") => "x86_64-unknown-linux-gnu.gz",
                ("linux", "aarch64") => "aarch64-unknown-linux-gnu.gz",
                ("macos", "x86_64") => "x86_64-apple-darwin.gz",
                ("macos", "aarch64") => "aarch64-apple-darwin.gz",
                _ => return None,
            };
            Some(format!("rust-analyzer-{target}"))
        }
        _ => None,
    }
}

/// Where the program is inside the unpacked release.
fn github_binary(name: &str, version: &str) -> String {
    match name {
        "clangd" => format!("clangd_{version}/bin/{}", executable("clangd")),
        _ => executable(name),
    }
}

/// The SHA-256 GitHub publishes for a release file.
async fn github_digest(endpoints: &Endpoints, repo: &str, version: &str, asset: &str) -> Result<String, String> {
    let release = get_json(&format!("{}/repos/{repo}/releases/tags/{version}", endpoints.github_api)).await?;
    let digest = release["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|entry| entry["name"] == asset)
        .and_then(|entry| entry["digest"].as_str())
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .ok_or_else(|| format!("GitHub publishes no SHA-256 for {asset}, so it cannot be checked"))?;
    Ok(digest.to_lowercase())
}

async fn install_github(tools: &Path, endpoints: &Endpoints, spec: &ManagedTool, repo: &str, version: &str, events: &Arc<dyn LspEvents>) -> Result<(), String> {
    let name = spec.name;
    let asset = github_asset(name, version).ok_or_else(|| format!("{name} has no release for this computer"))?;
    let pinned = (version == spec.version).then(|| spec.pinned.iter().find(|(file, _)| *file == asset).map(|(_, hash)| hash.to_string())).flatten();
    let expected = match pinned {
        Some(hash) => hash,
        None => github_digest(endpoints, repo, version, &asset).await?,
    };
    let folder_name = format!("{version}-{}", stamp());
    let folder = tools.join(name).join(&folder_name);
    let archive = tools.join(name).join(format!("{folder_name}.download"));
    let result = async {
        emit_progress(events, name, "downloading", Some(0), "");
        let url = format!("{}/{repo}/releases/download/{version}/{asset}", endpoints.github);
        let actual = download(&url, &archive, events, name).await?;
        if actual != expected {
            return Err(format!("The download of {name} does not match its published SHA-256, so it was not installed"));
        }
        emit_progress(events, name, "unpacking", None, "");
        let (archive_path, folder_path, binary_name) = (archive.clone(), folder.clone(), executable(name));
        tokio::task::spawn_blocking(move || {
            if asset.ends_with(".zip") {
                unzip(&archive_path, &folder_path)
            } else {
                gunzip(&archive_path, &folder_path.join(binary_name))
            }
        })
        .await
        .map_err(|error| error.to_string())??;
        let binary = github_binary(name, version);
        if !folder.join(&binary).is_file() {
            return Err(format!("The download does not contain {binary}"));
        }
        commit(tools, name, &Record { version: version.to_string(), folder: folder_name.clone(), binary })
    }
    .await;
    let _ = std::fs::remove_file(&archive);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    result
}

/// Unpacks a zip into `destination`, keeping the executable bit; entries that would land outside
/// it are refused.
fn unzip(archive: &Path, destination: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|error| error.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|error| format!("The download is not a valid zip: {error}"))?;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|error| error.to_string())?;
        let relative = entry.enclosed_name().ok_or_else(|| format!("The download contains an unsafe path: {}", entry.name().unwrap_or_default()))?;
        let path = destination.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&path).map_err(|error| error.to_string())?;
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut output = std::fs::File::create(&path).map_err(|error| error.to_string())?;
        std::io::copy(&mut entry, &mut output).map_err(|error| format!("Cannot unpack the download: {error}"))?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode & 0o777)).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

/// A single gzip-compressed program.
fn gunzip(archive: &Path, program: &Path) -> Result<(), String> {
    if let Some(parent) = program.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let input = std::fs::File::open(archive).map_err(|error| error.to_string())?;
    let mut decoder = flate2::read::GzDecoder::new(input);
    let mut output = std::fs::File::create(program).map_err(|error| error.to_string())?;
    std::io::copy(&mut decoder, &mut output).map_err(|error| format!("Cannot unpack the download: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(program, std::fs::Permissions::from_mode(0o755)).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The wheel files of a PyPI release with their SHA-256, as `--hash` arguments.
async fn pypi_hashes(endpoints: &Endpoints, package: &str, version: &str) -> Result<String, String> {
    let release = get_json(&format!("{}/pypi/{package}/{version}/json", endpoints.pypi)).await?;
    let hashes: Vec<String> = release["urls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|file| file["packagetype"] == "bdist_wheel")
        .filter_map(|file| file["digests"]["sha256"].as_str())
        .map(|hash| format!("--hash=sha256:{hash}"))
        .collect();
    if hashes.is_empty() {
        return Err(format!("PyPI lists no files for {package} {version}"));
    }
    Ok(hashes.join(" "))
}

async fn run(program: &Path, arguments: &[&str], directory: &Path, env: &[(&str, &str)], timeout: Duration) -> Result<(), String> {
    let mut command = crate::process::command(&program.to_string_lossy(), directory);
    command.args(arguments).envs(env.iter().copied()).stdin(std::process::Stdio::null());
    let output = tokio::time::timeout(timeout, command.output())
        .await
        .map_err(|_| format!("{} took too long", program.display()))?
        .map_err(|error| format!("Cannot run {}: {error}", program.display()))?;
    if output.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let last: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    Err(last[last.len().saturating_sub(4)..].join("\n"))
}

/// The Python to create the environment with: the first one on PATH that is new enough. Every
/// Python counts, not only the first `python3`: macOS has Apple's Python 3.9 in /usr/bin, which
/// can come before the one the user installed.
async fn find_python(endpoints: &Endpoints) -> Result<PathBuf, String> {
    let candidates: Vec<PathBuf> = match &endpoints.python {
        Some(python) => vec![python.clone()],
        None => python_candidates(),
    };
    first_new_enough(candidates).await
}

/// The first of `candidates` that runs as Python 3.10 or newer; the error names the ones too old.
async fn first_new_enough(candidates: Vec<PathBuf>) -> Result<PathBuf, String> {
    let needed = format!("Python {}.{} or newer", PYTHON_MINIMUM.0, PYTHON_MINIMUM.1);
    let mut too_old = Vec::new();
    for python in candidates {
        let mut command = crate::process::command(&python.to_string_lossy(), &std::env::temp_dir());
        command.args(["-c", "import sys; print(sys.version_info[0], sys.version_info[1])"]).stdin(std::process::Stdio::null());
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(10), command.output()).await else { continue };
        let text = String::from_utf8_lossy(&output.stdout);
        let mut parts = text.split_whitespace().filter_map(|part| part.parse::<u32>().ok());
        if let (Some(major), Some(minor)) = (parts.next(), parts.next()) {
            if (major, minor) >= PYTHON_MINIMUM {
                return Ok(python);
            }
            too_old.push(format!("Python {major}.{minor} at {}", python.display()));
        }
    }
    let found = if too_old.is_empty() { String::new() } else { format!(" (found only {})", too_old.join(", ")) };
    Err(format!("This needs {needed}{found}. Install it: {}", crate::toolchain::install_hint("python3")))
}

/// Every Python on PATH, by every usual name, each once.
fn python_candidates() -> Vec<PathBuf> {
    let mut names: Vec<String> = vec!["python3".to_string(), "python".to_string()];
    names.extend((PYTHON_MINIMUM.1..=20).rev().map(|minor| format!("python3.{minor}")));
    if cfg!(windows) {
        names.push("py".to_string());
    }
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut candidates: Vec<PathBuf> = Vec::new();
    for name in &names {
        for path in which::which_all(name).into_iter().flatten() {
            if !crate::toolchain::is_store_stub(&path) && !candidates.iter().any(|candidate| real(candidate) == real(&path)) {
                candidates.push(path);
            }
        }
    }
    candidates
}

async fn install_pypi(
    tools: &Path,
    endpoints: &Endpoints,
    spec: &ManagedTool,
    (package, script, dependency, dependency_version): (&str, &str, &str, &str),
    version: &str,
    events: &Arc<dyn LspEvents>,
) -> Result<(), String> {
    let name = spec.name;
    emit_progress(events, name, "installing", None, "");
    let python = find_python(endpoints).await?;
    // The tested version pins its dependency; a newer one takes the dependency's newest release.
    let mut requirements = format!("{package}=={version} {}\n", pypi_hashes(endpoints, package, version).await?);
    if !dependency.is_empty() {
        let dependency_version = if version == spec.version {
            dependency_version.to_string()
        } else {
            get_json(&format!("{}/pypi/{dependency}/json", endpoints.pypi)).await?["info"]["version"].as_str().ok_or("PyPI did not say the newest version")?.to_string()
        };
        requirements.push_str(&format!("{dependency}=={dependency_version} {}\n", pypi_hashes(endpoints, dependency, &dependency_version).await?));
    }
    // A virtual environment cannot move, so it is made in its final folder; until installed.json
    // names it, nothing uses it.
    let folder_name = format!("{version}-{}", stamp());
    let folder = tools.join(name).join(&folder_name);
    let result = async {
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        let requirements_file = folder.join("requirements.txt");
        std::fs::write(&requirements_file, requirements).map_err(|error| error.to_string())?;
        run(&python, &["-m", "venv", "venv"], &folder, &[], Duration::from_secs(120)).await.map_err(|error| format!("Cannot create the Python environment: {error}"))?;
        let scripts = if cfg!(windows) { "venv/Scripts" } else { "venv/bin" };
        let venv_python = folder.join(scripts).join(executable("python"));
        let index = format!("{}/simple", endpoints.pypi);
        run(
            &venv_python,
            &["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary=:all:", "--require-hashes", "--index-url", &index, "-r", "requirements.txt"],
            &folder,
            &[("PIP_NO_CACHE_DIR", "1")],
            Duration::from_secs(900),
        )
        .await
        .map_err(|error| format!("pip could not install {package}: {error}"))?;
        let binary = format!("{scripts}/{}", executable(if script.is_empty() { "python" } else { script }));
        if !folder.join(&binary).is_file() {
            return Err(format!("{package} installed without {script}"));
        }
        commit(tools, name, &Record { version: version.to_string(), folder: folder_name.clone(), binary })
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    result
}

async fn install_go(tools: &Path, endpoints: &Endpoints, spec: &ManagedTool, module: &str, version: &str, events: &Arc<dyn LspEvents>) -> Result<(), String> {
    let name = spec.name;
    let go = endpoints.go.clone().or_else(|| crate::toolchain::find_tool("go")).ok_or_else(|| format!("{name} is built with Go, which is not installed: winget install --id GoLang.Go -e"))?;
    emit_progress(events, name, "installing", None, "");
    let folder_name = format!("{version}-{}", stamp());
    let folder = tools.join(name).join(&folder_name);
    let result = async {
        let bin = folder.join("bin");
        std::fs::create_dir_all(&bin).map_err(|error| error.to_string())?;
        let target = format!("{module}@v{version}");
        let gobin = bin.to_string_lossy().into_owned();
        run(&go, &["install", &target], &folder, &[("GOBIN", &gobin)], Duration::from_secs(900)).await.map_err(|error| format!("go install {target} failed: {error}"))?;
        let binary = format!("bin/{}", executable(name));
        if !folder.join(&binary).is_file() {
            return Err(format!("go install did not produce {binary}"));
        }
        commit(tools, name, &Record { version: version.to_string(), folder: folder_name.clone(), binary })
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    result
}

// ---------------------------------------------------------------------------------------------
// Updates

/// A newer version of a server AGENTCode installed.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub tool: String,
    pub installed: String,
    pub latest: String,
}

/// tools/updates.json: the newest versions seen, and when they were looked up.
#[derive(Serialize, Deserialize, Default)]
struct UpdateCache {
    checked_at: u64,
    latest: BTreeMap<String, String>,
}

async fn latest_version(endpoints: &Endpoints, spec: &ManagedTool) -> Result<Option<String>, String> {
    Ok(match spec.source {
        Source::GitHub { repo } => get_json(&format!("{}/repos/{repo}/releases/latest", endpoints.github_api)).await?["tag_name"].as_str().map(str::to_string),
        Source::PyPi { package, .. } => get_json(&format!("{}/pypi/{package}/json", endpoints.pypi)).await?["info"]["version"].as_str().map(str::to_string),
        Source::Go { module, .. } => get_json(&format!("{}/{module}/@latest", endpoints.go_proxy)).await?["Version"].as_str().map(|version| version.trim_start_matches('v').to_string()),
        // Snapshots have no version to compare.
        Source::Eclipse => None,
        Source::Npm { package, .. } => get_json(&format!("{}/{package}/latest", endpoints.npm)).await?["version"].as_str().map(str::to_string),
    })
}

/// Newer versions of the servers AGENTCode installed. The sources are asked at most once a day
/// unless `force`; nothing is ever updated without the user.
pub async fn updates(force: bool) -> Vec<Update> {
    updates_with(&tools_directory(), &Endpoints::default(), force).await
}

async fn updates_with(tools: &Path, endpoints: &Endpoints, force: bool) -> Vec<Update> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let cache_file = tools.join("updates.json");
    let mut cache: UpdateCache = std::fs::read(&cache_file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    let installed: Vec<(&ManagedTool, Installed)> = TOOLS.iter().filter_map(|spec| installed_in(tools, spec.name).map(|found| (spec, found))).collect();
    let stale = force || now.saturating_sub(cache.checked_at) >= UPDATE_CHECK_INTERVAL.as_secs() || installed.iter().any(|(spec, _)| !cache.latest.contains_key(spec.name));
    if stale && !installed.is_empty() {
        let lookups = installed.iter().map(|(spec, _)| async move { (spec.name, latest_version(endpoints, spec).await) });
        let mut reached = false;
        for (name, result) in futures_util::future::join_all(lookups).await {
            if let Ok(Some(version)) = result {
                cache.latest.insert(name.to_string(), version);
                reached = true;
            }
        }
        // Offline: try again next time instead of waiting a day.
        if reached {
            cache.checked_at = now;
            if let Ok(bytes) = serde_json::to_vec_pretty(&cache) {
                let _ = std::fs::write(&cache_file, bytes);
            }
        }
    }
    installed
        .into_iter()
        .filter_map(|(spec, found)| {
            let latest = cache.latest.get(spec.name)?;
            (*latest != found.version && newer(latest, &found.version)).then(|| Update { tool: spec.name.to_string(), installed: found.version, latest: latest.clone() })
        })
        .collect()
}

/// "23.1.1" > "23.1.0", "2026-12-07" > "2026-11-30": numbers compared part by part.
fn newer(candidate: &str, current: &str) -> bool {
    let parts = |text: &str| text.split(['.', '-']).map(|part| part.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parts(candidate) > parts(current)
}

// ---------------------------------------------------------------------------------------------
// jdtls

fn plugin(home: &Path, prefix: &str) -> Option<PathBuf> {
    std::fs::read_dir(home.join("plugins"))
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.file_name().map(|name| name.to_string_lossy()).is_some_and(|name| name.starts_with(prefix) && name.ends_with(".jar")))
}

fn jdtls_home_in(tools: &Path) -> Option<PathBuf> {
    let home = tools.join(JDTLS);
    plugin(&home, "org.eclipse.equinox.launcher_").map(|_| home)
}

/// The downloaded server, when it is complete.
pub fn jdtls_home() -> Option<PathBuf> {
    jdtls_home_in(&tools_directory())
}

/// "1.44.0", from the name of its core plugin.
fn jdtls_core_version(home: &Path) -> Option<String> {
    let core = plugin(home, "org.eclipse.jdt.ls.core_")?;
    let name = core.file_name()?.to_string_lossy().into_owned();
    Some(name.strip_prefix("org.eclipse.jdt.ls.core_")?.split('.').take(3).collect::<Vec<_>>().join("."))
}

/// The major version in `java -version` output: "21.0.2" -> 21, "1.8.0_402" -> 8.
fn parse_java_major(text: &str) -> Option<u32> {
    let start = text.find("version \"")? + "version \"".len();
    let version = &text[start..];
    let mut parts = version.split(['.', '"', '_', '-', '+']);
    let first: u32 = parts.next()?.parse().ok()?;
    if first == 1 {
        return parts.next()?.parse().ok();
    }
    Some(first)
}

fn java_major(java: &Path) -> Option<u32> {
    let mut command = std::process::Command::new(java);
    command.arg("-version").stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().ok()?;
    parse_java_major(&String::from_utf8_lossy(&output.stderr)).or_else(|| parse_java_major(&String::from_utf8_lossy(&output.stdout)))
}

fn java_executable(jdk: &Path) -> PathBuf {
    jdk.join("bin").join(executable("java"))
}

/// Folders that hold JDKs: installers' defaults and the ones IntelliJ downloads (~/.jdks).
fn jdk_folders() -> Vec<PathBuf> {
    let mut parents = vec![home().join(".jdks")];
    if cfg!(windows) {
        for variable in ["ProgramFiles", "ProgramW6432"] {
            if let Some(folder) = std::env::var_os(variable).map(PathBuf::from) {
                for vendor in ["Eclipse Adoptium", "Java", "Microsoft", "Zulu", "Amazon Corretto", "BellSoft", "Semeru"] {
                    parents.push(folder.join(vendor));
                }
            }
        }
    } else if cfg!(target_os = "macos") {
        parents.push(PathBuf::from("/Library/Java/JavaVirtualMachines"));
    } else {
        parents.push(PathBuf::from("/usr/lib/jvm"));
    }
    let mut jdks = Vec::new();
    for parent in parents {
        for entry in std::fs::read_dir(parent).into_iter().flatten().filter_map(Result::ok) {
            let path = entry.path();
            let macos_home = path.join("Contents/Home");
            jdks.push(if macos_home.is_dir() { macos_home } else { path });
        }
    }
    jdks
}

/// A Java runtime of at least `minimum`: JAVA_HOME, then PATH, then the newest installed JDK.
pub fn find_java(minimum: u32) -> Option<PathBuf> {
    let mut first = Vec::new();
    if let Some(java_home) = std::env::var_os("JAVA_HOME") {
        first.push(java_executable(Path::new(&java_home)));
    }
    if let Ok(java) = which::which("java") {
        first.push(java);
    }
    if let Some(java) = first.into_iter().filter(|java| java.is_file()).find(|java| java_major(java).is_some_and(|major| major >= minimum)) {
        return Some(java);
    }
    jdk_folders()
        .into_iter()
        .map(|jdk| java_executable(&jdk))
        .filter(|java| java.is_file())
        .filter_map(|java| java_major(&java).map(|major| (major, java)))
        .filter(|(major, _)| *major >= minimum)
        .max_by_key(|(major, _)| *major)
        .map(|(_, java)| java)
}

/// True when the language server would be the downloaded one and no Java can run it.
pub fn needs_java(tool: &str) -> bool {
    tool == JDTLS && which::which(JDTLS).is_err() && jdtls_home().is_some() && find_java(JDTLS_JAVA).is_none()
}

/// `["jdtls", "-data", X]` from a profile becomes the java command that starts the downloaded
/// server. None when the command is not for a downloaded tool (or a jdtls on PATH is used).
pub fn launch_command(command: &[String]) -> Result<Option<Vec<String>>, String> {
    if command.first().map(String::as_str) != Some(JDTLS) || which::which(JDTLS).is_ok() {
        return Ok(None);
    }
    let Some(home) = jdtls_home() else { return Ok(None) };
    let launcher = plugin(&home, "org.eclipse.equinox.launcher_").ok_or("The Java language server download is incomplete")?;
    let java = find_java(JDTLS_JAVA).ok_or_else(|| format!("The Java language server needs {JAVA_HINT}"))?;
    let shared = home.join(if cfg!(windows) {
        "config_win"
    } else if cfg!(target_os = "macos") {
        "config_mac"
    } else {
        "config_linux"
    });
    // The download stays read-only; each user's OSGi state goes to its own folder, as the
    // official jdtls launcher script does.
    let configuration = tools_directory().join("jdtls-configuration");
    let mut launch: Vec<String> = [
        java.to_string_lossy().as_ref(),
        "-Declipse.application=org.eclipse.jdt.ls.core.id1",
        "-Dosgi.bundles.defaultStartLevel=4",
        "-Declipse.product=org.eclipse.jdt.ls.core.product",
        "-Dosgi.checkConfiguration=true",
        &format!("-Dosgi.sharedConfiguration.area={}", shared.to_string_lossy()),
        "-Dosgi.sharedConfiguration.area.readOnly=true",
        "-Dosgi.configuration.cascaded=true",
        "-Xms256m",
        "-Xmx2G",
        "--add-modules=ALL-SYSTEM",
        "--add-opens",
        "java.base/java.util=ALL-UNNAMED",
        "--add-opens",
        "java.base/java.lang=ALL-UNNAMED",
        "-jar",
        launcher.to_string_lossy().as_ref(),
        "-configuration",
        configuration.to_string_lossy().as_ref(),
    ]
    .iter()
    .map(|argument| argument.to_string())
    .collect();
    launch.extend(command[1..].iter().cloned());
    Ok(Some(launch))
}

/// Windows has bsdtar in System32; a Git for Windows tar earlier on PATH takes "C:" for a host.
fn tar_program() -> PathBuf {
    if cfg!(windows) {
        let system = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows"));
        let tar = system.join("System32").join("tar.exe");
        if tar.is_file() {
            return tar;
        }
    }
    PathBuf::from("tar")
}

/// Unpacks a .tar.gz into `destination` (created empty).
async fn extract(archive: &Path, destination: &Path) -> Result<(), String> {
    let _ = std::fs::remove_dir_all(destination);
    std::fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    let output = crate::process::command(&tar_program().to_string_lossy(), destination)
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(destination)
        .output()
        .await
        .map_err(|error| format!("Cannot run tar: {error}"))?;
    if !output.status.success() {
        return Err(format!("Cannot unpack the download: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

/// npm's name for this computer's platform package: "windows-x64", "darwin-arm64"...
fn npm_platform() -> Option<&'static str> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "windows-x64",
        ("windows", "aarch64") => "windows-arm64",
        ("macos", "x86_64") => "darwin-x64",
        ("macos", "aarch64") => "darwin-arm64",
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") => "linux-arm64",
        _ => return None,
    })
}

/// npm's integrity string ("sha512-<base64>") of a file.
fn npm_integrity(file: &Path) -> Result<String, String> {
    use base64::Engine;
    use sha2::Sha512;
    use std::io::Read;
    let mut input = std::fs::File::open(file).map_err(|error| error.to_string())?;
    let mut hasher = Sha512::new();
    let mut buffer = vec![0u8; 1 << 16];
    loop {
        let read = input.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("sha512-{}", base64::engine::general_purpose::STANDARD.encode(hasher.finalize())))
}

/// Downloads this platform's package of `package`, checks npm's integrity, and keeps its program.
async fn install_npm(tools: &Path, endpoints: &Endpoints, spec: &ManagedTool, package: &str, binary: &str, version: &str, events: &Arc<dyn LspEvents>) -> Result<(), String> {
    let name = spec.name;
    let platform = npm_platform().ok_or_else(|| format!("{name} has no build for this computer"))?;
    let platform_package = format!("{package}-{platform}");
    let pinned = (version == spec.version).then(|| spec.pinned.iter().find(|(entry, _)| *entry == platform).map(|(_, integrity)| integrity.to_string())).flatten();
    let expected = match pinned {
        Some(integrity) => integrity,
        None => get_json(&format!("{}/{platform_package}/{version}", endpoints.npm)).await?["dist"]["integrity"]
            .as_str()
            .filter(|integrity| integrity.starts_with("sha512-"))
            .map(str::to_string)
            .ok_or_else(|| format!("npm publishes no sha512 for {platform_package} {version}, so it cannot be checked"))?,
    };
    let folder_name = format!("{version}-{}", stamp());
    let folder = tools.join(name).join(&folder_name);
    let archive = tools.join(name).join(format!("{folder_name}.download.tgz"));
    let result = async {
        emit_progress(events, name, "downloading", Some(0), "");
        let url = format!("{}/{platform_package}/-/{platform_package}-{version}.tgz", endpoints.npm);
        download(&url, &archive, events, name).await?;
        let archive_path = archive.clone();
        let actual = tokio::task::spawn_blocking(move || npm_integrity(&archive_path)).await.map_err(|error| error.to_string())??;
        if actual != expected {
            return Err(format!("The download of {name} does not match npm's integrity hash, so it was not installed"));
        }
        emit_progress(events, name, "unpacking", None, "");
        extract(&archive, &folder).await?;
        let binary = format!("package/{}", executable(binary));
        if !folder.join(&binary).is_file() {
            return Err(format!("The download does not contain {binary}"));
        }
        commit(tools, name, &Record { version: version.to_string(), folder: folder_name.clone(), binary })
    }
    .await;
    let _ = std::fs::remove_file(&archive);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    result
}

/// jdtls keeps its own folder, tools/jdtls: download, unpack beside it, then swap it in.
async fn install_jdtls(url: &str, tools: &Path, events: &Arc<dyn LspEvents>) -> Result<(), String> {
    let tool = JDTLS;
    std::fs::create_dir_all(tools).map_err(|error| error.to_string())?;
    let archive = tools.join(format!("{tool}.download.tar.gz"));
    let unpacked = tools.join(format!("{tool}.new"));
    let result = async {
        emit_progress(events, tool, "downloading", Some(0), "");
        download(url, &archive, events, tool).await?;
        emit_progress(events, tool, "unpacking", None, "");
        extract(&archive, &unpacked).await?;
        if plugin(&unpacked, "org.eclipse.equinox.launcher_").is_none() {
            return Err("The download does not contain the Java language server".to_string());
        }
        let target = tools.join(tool);
        let _ = std::fs::remove_dir_all(&target);
        std::fs::rename(&unpacked, &target).map_err(|error| format!("Cannot move the server into place: {error}"))?;
        // OSGi state from an older version must not be reused.
        let _ = std::fs::remove_dir_all(tools.join("jdtls-configuration"));
        Ok(())
    }
    .await;
    let _ = std::fs::remove_file(&archive);
    let _ = std::fs::remove_dir_all(&unpacked);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn the_first_python_new_enough_is_chosen() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("agentic_pythons_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let fake = |name: &str, version: &str| {
            let path = folder.join(name);
            std::fs::write(&path, format!("#!/bin/sh\necho {version}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        // Apple's /usr/bin/python3 first, then the one the user installed.
        let (apple, installed) = (fake("python3", "3 9"), fake("python3.15", "3 15"));
        assert_eq!(first_new_enough(vec![apple.clone(), installed.clone()]).await, Ok(installed));
        let error = first_new_enough(vec![apple.clone()]).await.unwrap_err();
        assert!(error.contains("Python 3.10 or newer") && error.contains("found only Python 3.9 at") && error.contains(&crate::toolchain::install_hint("python3")), "{error}");
        let _ = std::fs::remove_dir_all(folder);
    }
    use std::sync::Mutex;

    #[derive(Default)]
    struct Recorder(Mutex<Vec<serde_json::Value>>);

    impl LspEvents for Recorder {
        fn emit(&self, _event: &str, payload: serde_json::Value) {
            self.0.lock().unwrap().push(payload);
        }
    }

    impl Recorder {
        fn phases(&self) -> Vec<String> {
            self.0.lock().unwrap().iter().map(|event| event["phase"].as_str().unwrap().to_string()).collect()
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("agentic_managed_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    /// A local web server: path -> (status, body, claimed length). A claimed length longer than
    /// the body makes the connection close early, like a cut-off download.
    async fn serve(routes: Vec<(String, u16, Vec<u8>, Option<usize>)>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let routes = routes.clone();
                tokio::spawn(async move {
                    let mut request = vec![0u8; 4096];
                    let read = socket.read(&mut request).await.unwrap_or(0);
                    let text = String::from_utf8_lossy(&request[..read]).to_string();
                    let path = text.split_whitespace().nth(1).unwrap_or("").to_string();
                    let (status, body, claimed) = routes.iter().find(|route| route.0 == path).map(|route| (route.1, route.2.clone(), route.3)).unwrap_or((404, b"missing".to_vec(), None));
                    let length = claimed.unwrap_or(body.len());
                    let header = format!("HTTP/1.1 {status} X\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n");
                    let _ = socket.write_all(header.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                });
            }
        });
        format!("http://{address}")
    }

    fn endpoints(base: &str) -> Endpoints {
        Endpoints {
            github: base.to_string(),
            github_api: format!("{base}/api"),
            pypi: format!("{base}/pypi-index"),
            go_proxy: format!("{base}/goproxy"),
            eclipse: format!("{base}/jdtls.tar.gz"),
            npm: format!("{base}/npm"),
            python: None,
            go: None,
        }
    }

    fn sha256(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    /// A zip like clangd's release: clangd_<version>/bin/clangd plus the builtin headers.
    fn clangd_zip(version: &str) -> Vec<u8> {
        use std::io::Write;
        let mut buffer = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buffer);
            let executable_file = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            zip.start_file(format!("clangd_{version}/bin/{}", executable("clangd")), executable_file).unwrap();
            zip.write_all(b"#!/bin/sh\necho clangd\n").unwrap();
            zip.start_file(format!("clangd_{version}/lib/clang/23/include/stddef.h"), zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"/* header */").unwrap();
            zip.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn every_platform_has_a_release_file_name() {
        // Only checks the names: which ones exist was verified against the GitHub releases.
        if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            assert_eq!(github_asset("clangd", "23.1.0").unwrap(), "clangd-linux-23.1.0.zip");
            assert_eq!(github_asset("rust-analyzer", "2026-11-30").unwrap(), "rust-analyzer-x86_64-unknown-linux-gnu.gz");
        }
        for spec in TOOLS.iter().filter(|spec| matches!(spec.source, Source::GitHub { .. })) {
            let asset = github_asset(spec.name, spec.version).unwrap();
            assert!(spec.pinned.iter().any(|(file, hash)| *file == asset && hash.len() == 64), "{asset} has no pinned hash");
        }
        assert_eq!(github_binary("clangd", "23.1.0"), format!("clangd_23.1.0/bin/{}", executable("clangd")));
        assert!(can_install("clangd") && can_install("basedpyright-langserver") && can_install("gopls") && !can_install("zig"));
    }

    #[test]
    fn versions_compare_by_number() {
        assert!(newer("23.1.1", "23.1.0"));
        assert!(newer("24.0.0", "23.1.9"));
        assert!(newer("2026-12-07", "2026-11-30"));
        assert!(newer("0.24.1", "0.24.0"));
        assert!(!newer("23.1.0", "23.1.0"));
        assert!(!newer("1.9.0", "1.10.0"));
    }

    /// A newer release is checked against the SHA-256 GitHub publishes; a match is installed and
    /// replaces the old version, a mismatch or a cut-off download changes nothing.
    #[tokio::test]
    async fn github_downloads_are_checked_and_swapped_in() {
        let Some(asset_new) = github_asset("clangd", "99.0.0") else { return };
        let asset_bad = github_asset("clangd", "99.0.1").unwrap();
        let asset_cut = github_asset("clangd", "99.0.2").unwrap();
        let good = clangd_zip("99.0.0");
        let release = |name: &str, hash: &str| json!({ "assets": [{ "name": name, "digest": format!("sha256:{hash}") }] }).to_string().into_bytes();
        let base = serve(vec![
            (format!("/clangd/clangd/releases/download/99.0.0/{asset_new}"), 200, good.clone(), None),
            ("/api/repos/clangd/clangd/releases/tags/99.0.0".into(), 200, release(&asset_new, &sha256(&good)), None),
            (format!("/clangd/clangd/releases/download/99.0.1/{asset_bad}"), 200, good.clone(), None),
            ("/api/repos/clangd/clangd/releases/tags/99.0.1".into(), 200, release(&asset_bad, &"0".repeat(64)), None),
            (format!("/clangd/clangd/releases/download/99.0.2/{asset_cut}"), 200, good[..good.len() / 2].to_vec(), Some(good.len())),
            ("/api/repos/clangd/clangd/releases/tags/99.0.2".into(), 200, release(&asset_cut, &sha256(&good)), None),
            ("/api/repos/clangd/clangd/releases/latest".into(), 200, json!({ "tag_name": "99.1.0" }).to_string().into_bytes(), None),
        ])
        .await;
        let tools = scratch("github").join("tools");
        let recorder = Arc::new(Recorder::default());

        install_with(&tools, &endpoints(&base), "clangd", Some("99.0.0"), recorder.clone()).await.unwrap();
        let first = installed_in(&tools, "clangd").expect("installed");
        assert_eq!(first.version, "99.0.0");
        assert!(first.binary.ends_with(format!("clangd_99.0.0/bin/{}", executable("clangd"))));
        assert!(first.binary.parent().unwrap().parent().unwrap().join("lib/clang/23/include/stddef.h").is_file(), "the headers stay beside clangd");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&first.binary).unwrap().permissions().mode() & 0o111, 0o111, "clangd can run");
        }
        let phases = recorder.phases();
        assert_eq!(phases.first().unwrap(), "downloading");
        assert!(phases.contains(&"unpacking".to_string()));
        assert_eq!(phases.last().unwrap(), "done");

        let wrong = install_with(&tools, &endpoints(&base), "clangd", Some("99.0.1"), recorder.clone()).await;
        assert!(wrong.unwrap_err().contains("does not match its published SHA-256"));
        let cut = install_with(&tools, &endpoints(&base), "clangd", Some("99.0.2"), recorder.clone()).await;
        assert!(cut.unwrap_err().contains("cut off"));
        assert_eq!(installed_in(&tools, "clangd").unwrap(), first, "failed installs leave the working one");
        let leftovers: Vec<String> = std::fs::read_dir(tools.join("clangd")).unwrap().filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(leftovers.len(), 2, "only installed.json and the one version: {leftovers:?}");
        assert_eq!(recorder.phases().last().unwrap(), "failed");

        // Updates: the newest version is reported once, then read from the day's cache.
        let found = updates_with(&tools, &endpoints(&base), false).await;
        assert_eq!(found, vec![Update { tool: "clangd".into(), installed: "99.0.0".into(), latest: "99.1.0".into() }]);
        let offline = endpoints("http://127.0.0.1:9");
        assert_eq!(updates_with(&tools, &offline, false).await, found, "cached for the day");
        assert!(tools.join("updates.json").is_file());

        remove_in(&tools, "clangd").unwrap();
        assert!(installed_in(&tools, "clangd").is_none() && !tools.join("clangd").exists());
        assert!(updates_with(&tools, &offline, false).await.is_empty());
        let _ = std::fs::remove_dir_all(tools.parent().unwrap());
    }

    /// rust-analyzer ships as one gzip-compressed program outside Windows.
    #[tokio::test]
    async fn a_gzip_release_becomes_the_program() {
        let Some(asset) = github_asset("rust-analyzer", "2099-01-05").filter(|asset| asset.ends_with(".gz")) else { return };
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, b"#!/bin/sh\necho rust-analyzer\n").unwrap();
        let body = encoder.finish().unwrap();
        let release = json!({ "assets": [{ "name": asset, "digest": format!("sha256:{}", sha256(&body)) }] }).to_string().into_bytes();
        let base = serve(vec![
            (format!("/rust-lang/rust-analyzer/releases/download/2099-01-05/{asset}"), 200, body, None),
            ("/api/repos/rust-lang/rust-analyzer/releases/tags/2099-01-05".into(), 200, release, None),
        ])
        .await;
        let tools = scratch("gzip").join("tools");
        install_with(&tools, &endpoints(&base), "rust-analyzer", Some("2099-01-05"), Arc::new(Recorder::default())).await.unwrap();
        let found = installed_in(&tools, "rust-analyzer").unwrap();
        assert_eq!(std::fs::read_to_string(&found.binary).unwrap(), "#!/bin/sh\necho rust-analyzer\n");
        let _ = std::fs::remove_dir_all(tools.parent().unwrap());
    }

    /// Without GitHub's hash a release that is not the tested one is refused.
    #[tokio::test]
    async fn an_unchecked_release_is_refused() {
        let base = serve(vec![]).await;
        let tools = scratch("unchecked").join("tools");
        let result = install_with(&tools, &endpoints(&base), "clangd", Some("98.0.0"), Arc::new(Recorder::default())).await;
        if github_asset("clangd", "98.0.0").is_some() {
            assert!(result.unwrap_err().contains("Cannot reach"));
            assert!(installed_in(&tools, "clangd").is_none());
        }
        let _ = std::fs::remove_dir_all(tools.parent().unwrap());
    }

    /// gopls: `go install` runs with GOBIN in the new folder. A stand-in for go records the call.
    #[cfg(unix)]
    #[tokio::test]
    async fn gopls_is_built_with_go_into_its_folder() {
        let base = scratch("go");
        let go = base.join("go");
        std::fs::write(&go, "#!/bin/sh\necho \"$@\" > \"$GOBIN/../arguments\"\nprintf '#!/bin/sh\\n' > \"$GOBIN/gopls\"\nchmod +x \"$GOBIN/gopls\"\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&go, std::fs::Permissions::from_mode(0o755)).unwrap();
        let tools = base.join("tools");
        let mut ends = endpoints("http://127.0.0.1:9");
        ends.go = Some(go);
        install_with(&tools, &ends, "gopls", None, Arc::new(Recorder::default())).await.unwrap();
        let found = installed_in(&tools, "gopls").unwrap();
        assert_eq!(found.version, "0.24.0");
        let arguments = std::fs::read_to_string(found.binary.parent().unwrap().parent().unwrap().join("arguments")).unwrap();
        assert_eq!(arguments.trim(), "install golang.org/x/tools/gopls@v0.24.0");

        // A failing build leaves nothing new behind.
        let failing = base.join("go-fails");
        std::fs::write(&failing, "#!/bin/sh\necho 'no network' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&failing, std::fs::Permissions::from_mode(0o755)).unwrap();
        ends.go = Some(failing);
        let error = install_with(&tools, &ends, "gopls", Some("0.25.0"), Arc::new(Recorder::default())).await.unwrap_err();
        assert!(error.contains("no network"), "{error}");
        assert_eq!(installed_in(&tools, "gopls").unwrap(), found);
        let _ = std::fs::remove_dir_all(base);
    }

    /// The real thing: basedpyright from PyPI into its own environment, every file checked
    /// against PyPI's hashes. Skipped without network or Python 3.10.
    #[tokio::test]
    async fn basedpyright_installs_from_pypi_into_its_own_environment() {
        if std::env::var_os("AGENTIC_NETWORK_TESTS").is_none() {
            return;
        }
        let tools = scratch("pypi").join("tools");
        let recorder = Arc::new(Recorder::default());
        install_with(&tools, &Endpoints::default(), "basedpyright-langserver", None, recorder.clone()).await.unwrap();
        let found = installed_in(&tools, "basedpyright-langserver").unwrap();
        assert_eq!(found.version, "1.40.2");
        assert!(found.binary.is_file());
        assert!(std::fs::read_to_string(found.binary.parent().unwrap().parent().unwrap().parent().unwrap().join("requirements.txt")).unwrap().contains("--hash=sha256:"));
        assert_eq!(recorder.phases().last().unwrap(), "done");
        // Kept for the language server test in lsp.rs.
        println!("BASEDPYRIGHT={}", found.binary.display());
    }

    #[test]
    fn java_versions_are_read_old_and_new() {
        assert_eq!(parse_java_major("openjdk version \"21.0.2\" 2024-01-16\nOpenJDK Runtime"), Some(21));
        assert_eq!(parse_java_major("java version \"1.8.0_402\""), Some(8));
        assert_eq!(parse_java_major("openjdk version \"17\" 2021-09-14"), Some(17));
        assert_eq!(parse_java_major("openjdk version \"25-ea\""), Some(25));
        assert_eq!(parse_java_major("nothing"), None);
    }

    #[test]
    fn finds_an_installed_java() {
        // This machine has OpenJDK 21; where there is none the answer must simply be None.
        if let Some(java) = find_java(JDTLS_JAVA) {
            assert!(java_major(&java).unwrap() >= JDTLS_JAVA);
        }
        assert!(find_java(999).is_none());
    }

    #[test]
    fn only_jdtls_commands_are_rewritten() {
        assert_eq!(launch_command(&["clangd".to_string()]).unwrap(), None);
    }

    /// Backlog.md's platform package from a fake npm: a wrong integrity is refused.
    #[tokio::test]
    async fn npm_platform_packages_are_checked_and_unpacked() {
        let Some(platform) = npm_platform() else { return };
        let base = scratch("npm");
        let package = base.join("source/package");
        std::fs::create_dir_all(&package).unwrap();
        std::fs::write(package.join(executable("backlog")), b"#!/bin/sh\necho 9.9.9\n").unwrap();
        let tarball = base.join("backlog.tgz");
        let status = std::process::Command::new(tar_program()).arg("-czf").arg(&tarball).arg("-C").arg(base.join("source")).arg("package").status().unwrap();
        assert!(status.success());
        let bytes = std::fs::read(&tarball).unwrap();
        let integrity = npm_integrity(&tarball).unwrap();
        let name = format!("backlog.md-{platform}");
        let metadata = serde_json::to_vec(&json!({ "dist": { "integrity": integrity } })).unwrap();
        let wrong = serde_json::to_vec(&json!({ "dist": { "integrity": "sha512-AAAA" } })).unwrap();
        let server = serve(vec![
            (format!("/npm/{name}/9.9.9"), 200, metadata, None),
            (format!("/npm/{name}/-/{name}-9.9.9.tgz"), 200, bytes.clone(), None),
            (format!("/npm/{name}/9.9.8"), 200, wrong, None),
            (format!("/npm/{name}/-/{name}-9.9.8.tgz"), 200, bytes, None),
        ])
        .await;
        let tools = base.join("tools");
        let recorder = Arc::new(Recorder::default());
        let error = install_with(&tools, &endpoints(&server), "backlog", Some("9.9.8"), recorder.clone()).await.unwrap_err();
        assert!(error.contains("integrity"), "{error}");
        assert!(installed_in(&tools, "backlog").is_none());
        install_with(&tools, &endpoints(&server), "backlog", Some("9.9.9"), recorder.clone()).await.unwrap();
        let installed = installed_in(&tools, "backlog").unwrap();
        assert_eq!(installed.version, "9.9.9");
        assert!(installed.binary.ends_with(format!("package/{}", executable("backlog"))));
        assert!(installed.binary.is_file());
        let _ = std::fs::remove_dir_all(base);
    }

    /// A local web server serves a fake jdtls archive: download, progress, unpack and swap in.
    #[tokio::test]
    async fn downloads_unpacks_and_swaps_in_jdtls() {
        let base = scratch("jdtls");
        let content = base.join("content");
        std::fs::create_dir_all(content.join("plugins")).unwrap();
        std::fs::create_dir_all(content.join("config_linux")).unwrap();
        std::fs::write(content.join("plugins/org.eclipse.equinox.launcher_1.7.0.v20250331-1702.jar"), "jar").unwrap();
        std::fs::write(content.join("plugins/org.eclipse.jdt.ls.core_1.44.0.202501221502.jar"), "jar").unwrap();
        let archive = base.join("jdtls.tar.gz");
        let status = std::process::Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(&content).arg(".").status().unwrap();
        assert!(status.success());
        let served = serve(vec![("/jdtls.tar.gz".into(), 200, std::fs::read(&archive).unwrap(), None)]).await;

        let tools = base.join("tools");
        let recorder = Arc::new(Recorder::default());
        install_with(&tools, &endpoints(&served), JDTLS, None, recorder.clone()).await.unwrap();
        assert!(jdtls_home_in(&tools).is_some());
        assert_eq!(installed_in(&tools, JDTLS).unwrap().version, "1.44.0");
        assert!(!tools.join("jdtls.download.tar.gz").exists() && !tools.join("jdtls.new").exists());
        let phases = recorder.phases();
        assert_eq!(phases.first().unwrap(), "downloading");
        assert!(phases.contains(&"unpacking".to_string()));
        assert_eq!(phases.last().unwrap(), "done");

        // A broken download leaves the working install alone.
        let failing = install_with(&tools, &endpoints("http://127.0.0.1:9"), JDTLS, None, recorder.clone()).await;
        assert!(failing.is_err());
        assert!(jdtls_home_in(&tools).is_some());
        remove_in(&tools, JDTLS).unwrap();
        assert!(jdtls_home_in(&tools).is_none());
        let _ = std::fs::remove_dir_all(base);
    }
}


