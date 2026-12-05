//! Tools Agentic IDE downloads itself because no package manager offers them on every platform:
//! the Java language server (Eclipse JDT LS). It goes to the user's data folder, not the project:
//! %LOCALAPPDATA%\agentic-ide\tools on Windows.

use crate::lsp::LspEvents;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub const JDTLS: &str = "jdtls";
const JDTLS_URL: &str = "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz";
/// JDT LS runs on Java 21 or newer (it still compiles projects for older Java versions).
pub const JDTLS_JAVA: u32 = 21;
pub const JAVA_HINT: &str = "Java 21 or newer: winget install --id EclipseAdoptium.Temurin.21.JDK -e";

pub fn is_managed(tool: &str) -> bool {
    tool == JDTLS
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
pub fn jdtls_version(home: &Path) -> Option<String> {
    let core = plugin(home, "org.eclipse.jdt.ls.core_")?;
    let name = core.file_name()?.to_string_lossy().into_owned();
    let version = name.strip_prefix("org.eclipse.jdt.ls.core_")?.split('.').take(3).collect::<Vec<_>>().join(".");
    Some(format!("JDT LS {version} · installed by Agentic IDE"))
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
    jdk.join("bin").join(if cfg!(windows) { "java.exe" } else { "java" })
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

fn emit_progress(events: &Arc<dyn LspEvents>, tool: &str, phase: &str, percent: Option<u64>, message: &str) {
    events.emit("tool-install", json!({ "tool": tool, "phase": phase, "percent": percent, "message": message }));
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

/// Downloads `url` into `file`, reporting progress.
async fn download(url: &str, file: &Path, events: &Arc<dyn LspEvents>, tool: &str) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
    let mut response = client.get(url).send().await.and_then(|response| response.error_for_status()).map_err(|error| format!("Cannot download {url}: {error}"))?;
    let total = response.content_length();
    let mut output = tokio::fs::File::create(file).await.map_err(|error| error.to_string())?;
    let mut received = 0u64;
    let mut reported = None;
    loop {
        let chunk = tokio::time::timeout(Duration::from_secs(60), response.chunk())
            .await
            .map_err(|_| "The download stalled for a minute".to_string())?
            .map_err(|error| format!("The download failed: {error}"))?;
        let Some(chunk) = chunk else { break };
        output.write_all(&chunk).await.map_err(|error| error.to_string())?;
        received += chunk.len() as u64;
        let percent = total.filter(|total| *total > 0).map(|total| received * 100 / total);
        if percent != reported {
            reported = percent;
            emit_progress(events, tool, "downloading", percent, "");
        }
    }
    output.flush().await.map_err(|error| error.to_string())?;
    Ok(())
}

/// Installs a tool into the tools folder: download, unpack beside it, then swap it in, so a failed
/// attempt never leaves a broken install behind.
pub async fn install(tool: &str, events: Arc<dyn LspEvents>) -> Result<(), String> {
    if tool != JDTLS {
        return Err(format!("Agentic IDE does not download {tool}"));
    }
    install_from(JDTLS_URL, &tools_directory(), events).await
}

async fn install_from(url: &str, tools: &Path, events: Arc<dyn LspEvents>) -> Result<(), String> {
    let tool = JDTLS;
    std::fs::create_dir_all(tools).map_err(|error| error.to_string())?;
    let archive = tools.join(format!("{tool}.download.tar.gz"));
    let unpacked = tools.join(format!("{tool}.new"));
    let result = async {
        emit_progress(&events, tool, "downloading", Some(0), "");
        download(url, &archive, &events, tool).await?;
        emit_progress(&events, tool, "unpacking", None, "");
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
    match &result {
        Ok(()) => {
            let message = if find_java(JDTLS_JAVA).is_none() { format!("Installed. It also needs {JAVA_HINT}") } else { String::new() };
            emit_progress(&events, tool, "done", Some(100), &message);
        }
        Err(error) => emit_progress(&events, tool, "failed", None, error),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Recorder(Mutex<Vec<serde_json::Value>>);

    impl LspEvents for Recorder {
        fn emit(&self, _event: &str, payload: serde_json::Value) {
            self.0.lock().unwrap().push(payload);
        }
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

    /// A local web server serves a fake jdtls archive: download, progress, unpack and swap in.
    #[tokio::test]
    async fn downloads_unpacks_and_swaps_in_the_server() {
        let base = std::env::temp_dir().join(format!("agentic_managed_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let content = base.join("content");
        std::fs::create_dir_all(content.join("plugins")).unwrap();
        std::fs::create_dir_all(content.join("config_linux")).unwrap();
        std::fs::write(content.join("plugins/org.eclipse.equinox.launcher_1.7.0.v20250331-1702.jar"), "jar").unwrap();
        std::fs::write(content.join("plugins/org.eclipse.jdt.ls.core_1.44.0.202501221502.jar"), "jar").unwrap();
        let archive = base.join("jdtls.tar.gz");
        let status = std::process::Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(&content).arg(".").status().unwrap();
        assert!(status.success());
        let bytes = std::fs::read(&archive).unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            let header = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/gzip\r\nConnection: close\r\n\r\n", bytes.len());
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(&bytes).await.unwrap();
        });

        let tools = base.join("tools");
        let recorder = Arc::new(Recorder::default());
        install_from(&format!("http://{address}/jdt-language-server-latest.tar.gz"), &tools, recorder.clone()).await.unwrap();
        let home = jdtls_home_in(&tools).expect("installed");
        assert_eq!(jdtls_version(&home).unwrap(), "JDT LS 1.44.0 · installed by Agentic IDE");
        assert!(!tools.join("jdtls.download.tar.gz").exists() && !tools.join("jdtls.new").exists());
        let phases: Vec<String> = recorder.0.lock().unwrap().iter().map(|event| event["phase"].as_str().unwrap().to_string()).collect();
        assert_eq!(phases.first().unwrap(), "downloading");
        assert!(phases.contains(&"unpacking".to_string()));
        assert_eq!(phases.last().unwrap(), "done");

        // A broken download leaves the working install alone.
        let failing = install_from("http://127.0.0.1:9/nothing.tar.gz", &tools, recorder.clone()).await;
        assert!(failing.is_err());
        assert!(jdtls_home_in(&tools).is_some());
        let _ = std::fs::remove_dir_all(base);
    }
}
