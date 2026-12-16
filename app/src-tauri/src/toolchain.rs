//! Which tools the detected languages need, whether they are installed, and how to install them.
//! Used by the Settings "Toolchain" section and by verification when a tool is missing.

use crate::core_bridge::CoreBridge;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub tool: String,
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub hint: String,
    /// Steps that use the tool, like "Rust · Build".
    pub needed_by: Vec<String>,
    /// True when every step that uses it is optional: verification works without it.
    pub optional: bool,
    /// An Install button can open the installer or the download page.
    pub installable: bool,
    /// The version AGENTCode installed, when the one in use is its own copy: it can be updated
    /// or removed from Settings.
    pub managed_version: Option<String>,
}

/// The C/C++ compiler is not one program: MSVC (found by CMake through the Visual Studio
/// installer), GCC or Clang. Profiles name it with this pseudo tool.
pub const CXX_COMPILER: &str = "c++ compiler";

/// How to install a tool on one platform.
#[derive(Clone, Copy)]
enum Install {
    /// A package-manager command, run in a terminal window the user can see and answer.
    Command(&'static str),
    /// No good one-line install: the official download page.
    Page(&'static str),
    /// AGENTCode installs it into its own tools folder (see managed.rs).
    Download,
}

/// What the Install button did.
pub enum InstallOutcome {
    /// The install command runs in a new terminal window.
    Terminal,
    /// Open this download page.
    Page(String),
    /// Downloaded and ready.
    Installed,
}

struct InstallSpec {
    windows: Install,
    mac: Install,
    linux: Install,
}

fn install_spec(tool: &str) -> Option<InstallSpec> {
    use Install::{Command, Download, Page};
    let spec = |windows, mac, linux| Some(InstallSpec { windows, mac, linux });
    match tool {
        CXX_COMPILER => spec(
            Command("winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override \"--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended\""),
            Command("xcode-select --install"),
            Command("sudo apt install build-essential"),
        ),
        "cmake" | "ctest" => spec(Command("winget install --id Kitware.CMake -e"), Command("brew install cmake"), Command("sudo apt install cmake")),
        "clang-tidy" | "clang-format" => spec(Command("winget install --id LLVM.LLVM -e"), Command("brew install llvm"), Command("sudo apt install clang-tidy clang-format")),
        "cargo" | "rustc" | "rustfmt" => spec(Command("winget install --id Rustlang.Rustup -e"), Page("https://rustup.rs"), Page("https://rustup.rs")),
        "cargo-clippy" => spec(Command("rustup component add clippy"), Command("rustup component add clippy"), Command("rustup component add clippy")),
        "python" | "python3" => spec(Command("winget install --id Python.Python.3.12 -e"), Command("brew install python"), Command("sudo apt install python3")),
        "pytest" | "ruff" | "mypy" => {
            let command = match tool {
                "pytest" => "python -m pip install pytest",
                "ruff" => "python -m pip install ruff",
                _ => "python -m pip install mypy",
            };
            spec(Command(command), Command(command), Command(command))
        }
        "node" | "npm" | "npx" => spec(Command("winget install --id OpenJS.NodeJS.LTS -e"), Command("brew install node"), Page("https://nodejs.org/en/download")),
        "pnpm" => spec(Command("npm install -g pnpm"), Command("npm install -g pnpm"), Command("npm install -g pnpm")),
        "yarn" => spec(Command("npm install -g yarn"), Command("npm install -g yarn"), Command("npm install -g yarn")),
        "go" | "gofmt" => spec(Command("winget install --id GoLang.Go -e"), Command("brew install go"), Page("https://go.dev/dl")),
        "mvn" => spec(Command("winget install --id Apache.Maven -e"), Command("brew install maven"), Command("sudo apt install maven")),
        "gradle" => spec(Page("https://gradle.org/install"), Command("brew install gradle"), Page("https://gradle.org/install")),
        // Language servers (autocomplete, live errors, go to definition). AGENTCode installs
        // clangd, rust-analyzer, basedpyright, gopls and jdtls itself where it can (see
        // install_for_this_platform); these commands are for the rest.
        "clangd" => spec(Command("winget install --id LLVM.LLVM -e"), Command("brew install llvm"), Command("sudo apt install clangd")),
        "pyright-langserver" | "pyright" => spec(Command("npm install -g pyright"), Command("npm install -g pyright"), Command("npm install -g pyright")),
        "basedpyright-langserver" | "basedpyright" => {
            spec(Command("python -m pip install basedpyright"), Command("python3 -m pip install basedpyright"), Command("python3 -m pip install basedpyright"))
        }
        "rust-analyzer" => spec(Command("rustup component add rust-analyzer"), Command("rustup component add rust-analyzer"), Command("rustup component add rust-analyzer")),
        "gopls" => spec(Command("go install golang.org/x/tools/gopls@latest"), Command("go install golang.org/x/tools/gopls@latest"), Command("go install golang.org/x/tools/gopls@latest")),
        "jdtls" => spec(Download, Download, Download),
        // Backlog.md, for the tasks of Tasks and pull requests.
        "backlog" => spec(Download, Download, Download),
        // OpenCode, the agent for Gemini, OpenRouter, DeepSeek and Mistral models.
        "opencode" => spec(Download, Download, Download),
        // Debuggers. debugpy and delve are installed by AGENTCode (managed.rs) where it can.
        "lldb-dap" => spec(Command("winget install --id LLVM.LLVM -e"), Command("xcode-select --install"), Command("sudo apt install lldb")),
        "gdb" => spec(Page("https://www.msys2.org"), Command("brew install gdb"), Command("sudo apt install gdb")),
        "debugpy" => spec(Command("python -m pip install debugpy"), Command("python3 -m pip install debugpy"), Command("python3 -m pip install debugpy")),
        "dlv" => {
            let command = "go install github.com/go-delve/delve/cmd/dlv@latest";
            spec(Command(command), Command(command), Command(command))
        }
        "java" | "javac" => spec(Command("winget install --id EclipseAdoptium.Temurin.21.JDK -e"), Command("brew install --cask temurin"), Command("sudo apt install openjdk-21-jdk")),
        _ => None,
    }
}

fn install_for_this_platform(tool: &str) -> Option<Install> {
    if crate::managed::can_install(tool) {
        return Some(Install::Download);
    }
    let spec = install_spec(tool)?;
    Some(if cfg!(windows) {
        spec.windows
    } else if cfg!(target_os = "macos") {
        spec.mac
    } else {
        spec.linux
    })
}

/// How to install a tool, for the current platform. Short enough for one line in the UI.
pub fn install_hint(tool: &str) -> String {
    match install_for_this_platform(tool) {
        Some(Install::Command(command)) if tool == CXX_COMPILER && cfg!(windows) => {
            format!("Install the Visual Studio Build Tools with the C++ workload: {command}")
        }
        Some(Install::Command(command)) => command.to_string(),
        Some(Install::Page(url)) => format!("Download it from {url}"),
        Some(Install::Download) => crate::managed::install_hint(tool).unwrap_or_else(|| format!("Install downloads {tool} for AGENTCode")),
        None => format!("Install {tool} and make sure it is on PATH"),
    }
}

pub fn can_install(tool: &str) -> bool {
    install_for_this_platform(tool).is_some()
}

/// Language servers AGENTCode installs itself (managed.rs); for other tools, shows the install
/// command in a new terminal window, where the user sees what it does and answers its questions
/// (licence, administrator rights, sudo password); nothing is accepted for them. Returns the page to
/// open instead when a tool has no install command. `version` picks another version of a server
/// AGENTCode installs (an update).
pub async fn install(tool: &str, version: Option<&str>, events: std::sync::Arc<dyn crate::lsp::LspEvents>) -> Result<InstallOutcome, String> {
    let install = install_for_this_platform(tool).ok_or_else(|| format!("No installer is known for {tool}"))?;
    let command = match install {
        Install::Page(url) => return Ok(InstallOutcome::Page(url.to_string())),
        Install::Download => {
            crate::managed::install(tool, version, events).await?;
            return Ok(InstallOutcome::Installed);
        }
        Install::Command(command) => command,
    };
    open_terminal(command, &format!("Install {tool}"))?;
    Ok(InstallOutcome::Terminal)
}

fn open_terminal(command: &str, title: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // "start" opens a new console window; "cmd /k" keeps it open to read the result.
        std::process::Command::new("cmd")
            .raw_arg(format!("/c start \"{title}\" cmd /k {command}"))
            .spawn()
            .map_err(|error| format!("Cannot open a terminal: {error}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = title;
        let script = format!("tell application \"Terminal\" to do script \"{}\"", command.replace('\\', "\\\\").replace('"', "\\\""));
        std::process::Command::new("osascript")
            .args(["-e", &script, "-e", "tell application \"Terminal\" to activate"])
            .spawn()
            .map_err(|error| format!("Cannot open Terminal: {error}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = title;
        let shell = format!("{command}; echo; echo 'Done. You can close this window.'; exec bash");
        let terminals: [(&str, &[&str]); 5] = [
            ("x-terminal-emulator", &["-e", "bash", "-c"]),
            ("gnome-terminal", &["--", "bash", "-c"]),
            ("konsole", &["-e", "bash", "-c"]),
            ("xfce4-terminal", &["-x", "bash", "-c"]),
            ("xterm", &["-e", "bash", "-c"]),
        ];
        for (terminal, arguments) in terminals {
            if let Ok(path) = which::which(terminal) {
                std::process::Command::new(path)
                    .args(arguments)
                    .arg(&shell)
                    .spawn()
                    .map_err(|error| format!("Cannot open {terminal}: {error}"))?;
                return Ok(());
            }
        }
        Err(format!("No terminal found. Run this yourself: {command}"))
    }
}

/// Arguments that print a version. Most tools take --version; a few do not.
fn version_arguments(tool: &str) -> &'static [&'static str] {
    match tool {
        "go" => &["version"],
        // debugpy is a Python module: its "program" is the Python that has it.
        "debugpy" => &["-c", "import debugpy; print('debugpy ' + debugpy.__version__)"],
        "dlv" => &["version"],
        "mvn" => &["-v"],
        _ => &["--version"],
    }
}

async fn tool_version(path: &Path, tool: &str) -> Option<String> {
    if tool == CXX_COMPILER && path.is_dir() {
        return Some(format!("MSVC · {}", path.file_name()?.to_string_lossy()));
    }
    if crate::managed::is_managed_path(path) {
        return crate::managed::version_label(tool);
    }
    // pyright-langserver and basedpyright-langserver have no --version (they fail asking for
    // --stdio); the command-line tool installed beside them has one.
    let program = match tool.strip_suffix("-langserver") {
        Some(cli) => {
            let name = path.file_name()?.to_string_lossy().replacen(tool, cli, 1);
            let sibling = path.with_file_name(name);
            if !sibling.is_file() {
                return None;
            }
            sibling
        }
        None => path.to_path_buf(),
    };
    let mut command = crate::process::command(&program.to_string_lossy(), &std::env::temp_dir());
    command.args(version_arguments(tool)).stdin(std::process::Stdio::null());
    let output = tokio::time::timeout(VERSION_TIMEOUT, command.output()).await.ok()?.ok()?;
    // A program that fails prints an error, not a version: the list then just says "installed".
    if !output.status.success() {
        return None;
    }
    let text = if output.stdout.is_empty() { output.stderr } else { output.stdout };
    let text = String::from_utf8_lossy(&text);
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(80).collect())
}

pub fn find_tool(tool: &str) -> Option<PathBuf> {
    if let Some(found) = find_tool_once(tool) {
        return Some(found);
    }
    // A tool installed while the app runs is on the new PATH only, which this process has not seen.
    if refresh_path() {
        return find_tool_once(tool);
    }
    None
}

fn find_tool_once(tool: &str) -> Option<PathBuf> {
    if tool == CXX_COMPILER {
        return find_cxx_compiler();
    }
    if tool == "debugpy" {
        return find_debugpy();
    }
    // The user's own copy first, then where installers put it, then AGENTCode's copy.
    if let Ok(path) = which::which(tool) {
        if !is_store_stub(&path) {
            return Some(path);
        }
    }
    find_in(&install_locations(tool), tool).or_else(|| crate::managed::installed(tool).map(|installed| installed.binary))
}

/// debugpy is a Python module, not a program: the user's Python when it has debugpy, else the
/// Python of AGENTCode's own copy.
fn find_debugpy() -> Option<PathBuf> {
    for name in ["python3", "python", "py"] {
        let Some(python) = find_tool_once(name) else { continue };
        let mut command = std::process::Command::new(&python);
        command.args(["-c", "import debugpy"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        if command.status().is_ok_and(|status| status.success()) {
            return Some(python);
        }
        // The first Python that runs is the one programs run with.
        break;
    }
    crate::managed::installed("debugpy").map(|installed| installed.binary)
}

/// The executable `tool` in the first of `directories` that has it.
fn find_in(directories: &[PathBuf], tool: &str) -> Option<PathBuf> {
    let name = if cfg!(windows) { format!("{tool}.exe") } else { tool.to_string() };
    directories.iter().map(|directory| directory.join(&name)).find(|path| path.is_file())
}

/// Where installers put tools without adding them to PATH: the LLVM installer for Windows (winget
/// included) leaves PATH alone unless asked, Visual Studio ships its own clangd, and Homebrew's
/// LLVM is "keg-only".
fn install_locations(tool: &str) -> Vec<PathBuf> {
    let llvm_tools = ["clangd", "clang", "clang++", "clang-cl", "clang-format", "clang-tidy", "lld", "lldb", "lldb-dap"];
    if !llvm_tools.contains(&tool) {
        return Vec::new();
    }
    let mut directories = Vec::new();
    #[cfg(windows)]
    {
        for variable in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(folder) = std::env::var_os(variable) {
                directories.push(PathBuf::from(folder).join("LLVM\\bin"));
            }
        }
        if let Some(visual_studio) = visual_studio_folder() {
            directories.push(visual_studio.join("VC\\Tools\\Llvm\\x64\\bin"));
            directories.push(visual_studio.join("VC\\Tools\\Llvm\\bin"));
        }
    }
    #[cfg(not(windows))]
    {
        directories.push(PathBuf::from("/opt/homebrew/opt/llvm/bin"));
        directories.push(PathBuf::from("/usr/local/opt/llvm/bin"));
        // Debian and Ubuntu: /usr/lib/llvm-18/bin, newest first (only some names are on PATH).
        let mut versions: Vec<(u32, PathBuf)> = std::fs::read_dir("/usr/lib")
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let version = entry.file_name().to_string_lossy().strip_prefix("llvm-")?.parse().ok()?;
                Some((version, entry.path().join("bin")))
            })
            .collect();
        versions.sort_by_key(|(version, _)| std::cmp::Reverse(*version));
        directories.extend(versions.into_iter().map(|(_, directory)| directory));
    }
    #[cfg(target_os = "macos")]
    {
        // Xcode's command line tools have lldb-dap, outside PATH.
        directories.push(PathBuf::from("/Library/Developer/CommandLineTools/usr/bin"));
        directories.push(PathBuf::from("/Applications/Xcode.app/Contents/Developer/usr/bin"));
    }
    directories
}

/// The newest Visual Studio installation (any edition, also Build Tools), found once.
#[cfg(windows)]
fn visual_studio_folder() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    static FOUND: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    FOUND
        .get_or_init(|| {
            let program_files = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Program Files (x86)"));
            let vswhere = program_files.join("Microsoft Visual Studio\\Installer\\vswhere.exe");
            let output = std::process::Command::new(vswhere)
                .args(["-latest", "-products", "*", "-property", "installationPath"])
                .creation_flags(0x0800_0000)
                .output()
                .ok()?;
            let folder = String::from_utf8_lossy(&output.stdout).trim().to_string();
            (output.status.success() && !folder.is_empty()).then(|| PathBuf::from(folder))
        })
        .clone()
}

/// MSVC is found the way CMake finds it, through the Visual Studio installer; otherwise any
/// GCC or Clang on PATH counts.
fn find_cxx_compiler() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let program_files = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Program Files (x86)"));
        let vswhere = program_files.join("Microsoft Visual Studio\\Installer\\vswhere.exe");
        if vswhere.is_file() {
            use std::os::windows::process::CommandExt;
            let output = std::process::Command::new(&vswhere)
                .args(["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"])
                .creation_flags(0x0800_0000)
                .output()
                .ok()?;
            let installation = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if output.status.success() && !installation.is_empty() {
                return Some(PathBuf::from(installation));
            }
        }
    }
    ["c++", "g++", "clang++", "cl"].iter().find_map(|name| which::which(name).ok())
}

/// Windows ships "python.exe" placeholders that only open the Microsoft Store. They are not Python.
pub fn is_store_stub(path: &Path) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let text = path.to_string_lossy().to_lowercase();
    let name = path.file_stem().map(|stem| stem.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !text.contains("\\microsoft\\windowsapps\\") || !name.starts_with("python") {
        return false;
    }
    static CHECKED: std::sync::Mutex<Option<std::collections::HashMap<PathBuf, bool>>> = std::sync::Mutex::new(None);
    if let Some(known) = CHECKED.lock().ok().and_then(|cache| cache.as_ref().and_then(|map| map.get(path).copied())) {
        return known;
    }
    // The placeholder prints "Python was not found" and exits with 9009; a Store-installed Python answers.
    let stub = !std::process::Command::new(path)
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success());
    if let Ok(mut cache) = CHECKED.lock() {
        cache.get_or_insert_with(Default::default).insert(path.to_path_buf(), stub);
    }
    stub
}

/// Windows: reads PATH again from the registry, at most every 10 seconds. Returns true when it changed.
fn refresh_path() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::sync::Mutex;
        use std::time::Instant;
        static LAST: Mutex<Option<Instant>> = Mutex::new(None);
        {
            let Ok(mut last) = LAST.lock() else { return false };
            if last.is_some_and(|time| time.elapsed() < Duration::from_secs(10)) {
                return false;
            }
            *last = Some(Instant::now());
        }
        let script = "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
        let Ok(output) = std::process::Command::new("powershell").args(["-NoProfile", "-Command", script]).creation_flags(0x0800_0000).output() else {
            return false;
        };
        let fresh = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let current = std::env::var("PATH").unwrap_or_default();
        if !output.status.success() || fresh.is_empty() || fresh == current {
            return false;
        }
        std::env::set_var("PATH", fresh);
        true
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// An app opened from the Finder or the Dock on macOS gets only /usr/bin:/bin:/usr/sbin:/sbin, not
/// the PATH of the user's shell: Homebrew, python.org's Python, ~/.cargo/bin, nvm. Without it
/// AGENTCode finds Apple's old Python 3.9 in /usr/bin, or nothing. So, once at start, it asks the
/// login shell for its PATH and puts it in front. Started from a terminal (TERM is set), the PATH
/// is already the shell's.
#[cfg(target_os = "macos")]
pub fn adopt_login_shell_path() {
    if std::env::var_os("TERM").is_some() {
        return;
    }
    let shell = std::env::var("SHELL").ok().filter(|shell| shell.starts_with('/')).unwrap_or_else(|| "/bin/zsh".to_string());
    let current = std::env::var("PATH").unwrap_or_default();
    let mut path = login_shell_path(&shell, Duration::from_secs(4)).map(|shell_path| merged_path(&shell_path, &current)).unwrap_or(current);
    // Where installers put programs, in case the shell did not answer.
    let home = std::env::var("HOME").unwrap_or_default();
    for folder in ["/opt/homebrew/bin", "/usr/local/bin", "/Library/Frameworks/Python.framework/Versions/Current/bin", &format!("{home}/.cargo/bin")] {
        if Path::new(folder).is_dir() {
            path = merged_path(&path, folder);
        }
    }
    log::info!("PATH from the login shell {shell}: {path}");
    std::env::set_var("PATH", path);
}

/// The PATH that `shell`'s login, interactive start-up files make, or None when it does not answer
/// within `timeout`. Markers set it apart from whatever the start-up files print.
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn login_shell_path(shell: &str, timeout: Duration) -> Option<String> {
    const MARKER: &str = "__AGENTCODE_PATH__";
    let mut child = std::process::Command::new(shell)
        .args(["-l", "-i", "-c", &format!("printf '{MARKER}%s{MARKER}' \"$PATH\"")])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < timeout => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut output = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take()?, &mut output).ok()?;
    let path = output.split(MARKER).nth(1)?.trim();
    (!path.is_empty()).then(|| path.to_string())
}

/// `first`'s folders, then those of `then` that `first` does not have.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn merged_path(first: &str, then: &str) -> String {
    let mut folders: Vec<&str> = Vec::new();
    for folder in first.split(':').chain(then.split(':')) {
        if !folder.is_empty() && !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    folders.join(":")
}

/// Every tool named by the detected steps, with where it is and its version.
pub async fn status(core: &CoreBridge, root: &Path, profiles_directory: &Path) -> Result<Vec<ToolStatus>, String> {
    let detection = core
        .call(
            "project.detect",
            json!({ "root": root, "config_root": root, "profiles_dir": profiles_directory }),
        )
        .await?;

    // tool -> (step labels, every use optional)
    let mut tools: BTreeMap<String, (Vec<String>, bool)> = BTreeMap::new();
    let languages = detection["languages"].as_array().cloned().unwrap_or_default();
    for language in &languages {
        let name = language["name"].as_str().unwrap_or("");
        for step in language["steps"].as_array().into_iter().flatten() {
            let label = format!("{name} · {}", step["name"].as_str().unwrap_or(""));
            let optional = step["optional"].as_bool().unwrap_or(false);
            for tool in step["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let entry = tools.entry(tool.to_string()).or_insert_with(|| (Vec::new(), true));
                entry.0.push(label.clone());
                entry.1 &= optional;
            }
        }
        // The language server is optional: without it the editor still works, with less help.
        for tool in language["lsp"]["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            let entry = tools.entry(tool.to_string()).or_insert_with(|| (Vec::new(), true));
            let label = format!("{name} · Language server");
            if !entry.0.contains(&label) {
                entry.0.push(label);
            }
        }
        // The Run button needs its tools too.
        let profile = language["id"].as_str().unwrap_or("");
        let folder = root.join(language["directory"].as_str().unwrap_or(""));
        // A rule for Maven projects only counts where there is a pom.xml (and so on).
        let applies = |rule: &&Value| {
            let markers: Vec<&str> = rule["project_markers"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            markers.is_empty() || markers.iter().any(|marker| folder.join(marker).is_file() || root.join(marker).is_file())
        };
        let run_rules = std::iter::once(&language["run"]).chain(detection["run_files"].as_array().into_iter().flatten().filter(|rule| rule["profile"] == profile).filter(applies));
        for rule in run_rules.filter(|rule| rule.is_object()) {
            for tool in rule["tools"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                let entry = tools.entry(tool.to_string()).or_insert_with(|| (Vec::new(), true));
                let label = format!("{name} · Run");
                if !entry.0.contains(&label) {
                    entry.0.push(label);
                }
                entry.1 = false;
            }
            // Debuggers are optional, and one of a rule's list is enough (lldb-dap or GDB).
            let adapters: Vec<&str> = rule["debug"]["adapter"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let shown = adapters.iter().find(|adapter| find_tool(adapter).is_some()).or(adapters.first());
            if let Some(adapter) = shown {
                let entry = tools.entry(adapter.to_string()).or_insert_with(|| (Vec::new(), true));
                let label = format!("{name} · Debug");
                if !entry.0.contains(&label) {
                    entry.0.push(label);
                }
            }
        }
    }

    let checks = tools.into_iter().map(|(tool, (needed_by, optional))| async move {
        let path = find_tool(&tool);
        let version = match &path {
            Some(path) => tool_version(path, &tool).await,
            None => None,
        };
        let managed_version = path.as_deref().filter(|path| crate::managed::is_managed_path(path)).and_then(|_| crate::managed::installed(&tool)).map(|installed| installed.version);
        ToolStatus {
            managed_version,
            hint: install_hint(&tool),
            installable: can_install(&tool),
            found: path.is_some(),
            path: path.map(|path| path.to_string_lossy().into_owned()),
            version,
            tool,
            needed_by,
            optional,
        }
    });
    Ok(futures_util::future::join_all(checks).await)
}

#[cfg(test)]
mod tests {

    #[test]
    fn tools_outside_path_are_found_in_their_install_folder() {
        let folder = std::env::temp_dir().join(format!("agentic_llvm_bin_{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let name = if cfg!(windows) { "clangd.exe" } else { "clangd" };
        std::fs::write(folder.join(name), "").unwrap();
        let empty = folder.join("missing");
        assert_eq!(find_in(&[empty.clone(), folder.clone()], "clangd"), Some(folder.join(name)));
        assert_eq!(find_in(&[empty], "clangd"), None);
        assert!(install_locations("clangd").len() >= 2);
        assert!(install_locations("python").is_empty());
        let _ = std::fs::remove_dir_all(folder);
    }

    use super::*;

    #[test]
    fn the_shell_path_comes_first_without_repeats() {
        assert_eq!(merged_path("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin::/usr/sbin"), "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin");
        assert_eq!(merged_path("", "/usr/bin"), "/usr/bin");
    }

    #[cfg(unix)]
    #[test]
    fn the_login_shell_says_its_path() {
        let path = login_shell_path("/bin/sh", Duration::from_secs(5)).expect("sh answers");
        assert!(path.split(':').any(|folder| folder == "/usr/bin" || folder == "/bin"), "{path}");
        assert!(login_shell_path("/no/such/shell", Duration::from_secs(1)).is_none());
    }

    #[test]
    fn every_builtin_tool_has_a_specific_hint() {
        for tool in ["cmake", "ctest", "clang-tidy", "cargo", "cargo-clippy", "pytest", "ruff", "mypy", "npm", "npx", "go", "mvn"] {
            assert!(!install_hint(tool).starts_with("Install ") || install_hint(tool).contains("http"), "{tool}: {}", install_hint(tool));
        }
        assert_eq!(install_hint("zig"), "Install zig and make sure it is on PATH");
    }

    #[tokio::test]
    async fn compilers_and_installers_are_known() {
        // This machine has GCC; on Windows the Visual Studio installer is asked instead.
        if cfg!(unix) && which::which("c++").is_ok() {
            assert!(find_tool(CXX_COMPILER).is_some());
        }
        assert!(can_install(CXX_COMPILER));
        assert!(can_install("mvn"));
        assert!(!can_install("zig"));
        if cfg!(all(unix, not(target_os = "macos"))) {
            // No install command on Linux: the download page is opened instead of a terminal.
            let events: std::sync::Arc<dyn crate::lsp::LspEvents> = std::sync::Arc::new(NoEvents);
            assert!(matches!(install("gradle", None, events).await.unwrap(), InstallOutcome::Page(page) if page == "https://gradle.org/install"));
            assert_eq!(install_hint(CXX_COMPILER), "sudo apt install build-essential");
        }
        assert!(install("zig", None, std::sync::Arc::new(NoEvents)).await.is_err());
        assert!(can_install("jdtls") && install_hint("jdtls").contains("Java 21"));
        // Language servers AGENTCode installs itself say so, with the version.
        if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            assert_eq!(install_hint("clangd"), "Install downloads clangd 23.1.0 for AGENTCode (about 30 MB)");
        }
        assert!(install_hint("basedpyright-langserver").contains("Python 3.10 or newer"));
        assert!(install_hint("gopls").contains("needs Go"));
    }

    struct NoEvents;

    impl crate::lsp::LspEvents for NoEvents {
        fn emit(&self, _event: &str, _payload: serde_json::Value) {}
    }

    #[tokio::test]
    async fn only_tools_of_rules_that_apply_are_listed() {
        let Some(core_path) = crate::core_bridge::locate_core() else { return };
        let Ok(core) = CoreBridge::spawn(core_path).await else { return };
        let root = std::env::temp_dir().join(format!("agentic_toolchain_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        for name in ["Main", "Cart", "Item"] {
            std::fs::write(root.join(format!("src/{name}.java")), format!("public class {name} {{}}\n")).unwrap();
        }
        let listed: Vec<String> = status(&core, &root, &root.join("no-profiles")).await.unwrap().into_iter().map(|tool| tool.tool).collect();
        assert!(listed.contains(&"javac".to_string()), "{listed:?}");
        assert!(!listed.contains(&"mvn".to_string()), "a project without pom.xml does not need Maven: {listed:?}");

        std::fs::write(root.join("pom.xml"), "<project/>").unwrap();
        let listed: Vec<String> = status(&core, &root, &root.join("no-profiles")).await.unwrap().into_iter().map(|tool| tool.tool).collect();
        assert!(listed.contains(&"mvn".to_string()), "{listed:?}");
        let _ = std::fs::remove_dir_all(root);
    }

    /// pyright-langserver fails on --version; the version comes from pyright beside it.
    #[cfg(unix)]
    #[tokio::test]
    async fn language_servers_without_version_ask_their_command_line_tool() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("agentic_versions_{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let script = |name: &str, body: &str| {
            let path = folder.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let server = script("pyright-langserver", "echo 'Error: Connection input stream is not set.' >&2; exit 1");
        assert_eq!(tool_version(&server, "pyright-langserver").await, None, "no sibling: no version, and no error text");
        script("pyright", "echo 'pyright 1.1.414'");
        assert_eq!(tool_version(&server, "pyright-langserver").await.as_deref(), Some("pyright 1.1.414"));
        let failing = script("ruff", "echo 'error: unexpected argument' >&2; exit 2");
        assert_eq!(tool_version(&failing, "ruff").await, None);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn go_prints_its_version_with_a_subcommand() {
        assert_eq!(version_arguments("go"), &["version"]);
        assert_eq!(version_arguments("cargo"), &["--version"]);
    }
}
