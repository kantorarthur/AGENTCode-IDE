mod agents;
mod anthropic;
mod backlog;
mod chatgpt;
mod compile_db;
mod codex_agent;
mod core_bridge;
mod debug;
mod files;
mod git;
mod helpers;
mod inline;
mod local_models;
mod opencode_agent;
mod lsp;
mod managed;
mod profile_files;
mod process;
mod pulls;
mod review;
mod run;
mod secrets;
mod terminal;
mod toolchain;
mod trust;
mod verify;

use agents::{AgentManager, StartAgentArgs, StartedAgent, ANTHROPIC_PROVIDER};
use core_bridge::CoreBridge;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    core: Result<Arc<CoreBridge>, String>,
    agents: Arc<AgentManager>,
    chatgpt: Arc<chatgpt::Store>,
    trust: Arc<trust::TrustStore>,
    runs: run::RunManager,
    debugger: Arc<debug::DebugManager>,
    reviews: Arc<review::ReviewManager>,
    lsp: lsp::LspManager,
    terminals: terminal::TerminalManager,
    inline: inline::InlineState,
    /// User language profiles (*.json) that add to or replace the built-in ones.
    profiles_directory: PathBuf,
    /// One cancel switch per running verification, by tab.
    verifications: tokio::sync::Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
}

impl AppState {
    fn core(&self) -> Result<Arc<CoreBridge>, String> {
        self.core.clone()
    }
}

#[tauri::command]
async fn core_call(state: State<'_, AppState>, method: String, params: Value) -> Result<Value, String> {
    state.core()?.call(&method, params).await
}

#[tauri::command]
fn api_key_status(provider: String) -> Result<bool, String> {
    Ok(secrets::get_api_key(&provider)?.is_some())
}

#[tauri::command]
fn set_api_key(provider: String, key: String) -> Result<(), String> {
    secrets::set_api_key(&provider, &key)
}

#[tauri::command]
fn delete_api_key(provider: String) -> Result<(), String> {
    secrets::delete_api_key(&provider)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TokenCount {
    tokens: u64,
    exact: bool,
}

/// Exact when an API key is set (Anthropic's free counting endpoint), otherwise the core's estimate.
#[tauri::command]
async fn count_prompt_tokens(state: State<'_, AppState>, project_root: String, model: String, prompt: String) -> Result<TokenCount, String> {
    let memory = tokio::fs::read_to_string(PathBuf::from(&project_root).join("CLAUDE.md"))
        .await
        .unwrap_or_default();

    if let Some(key) = secrets::get_api_key(ANTHROPIC_PROVIDER)? {
        if let Ok(tokens) = anthropic::count_tokens(&key, &model, &prompt, &memory).await {
            return Ok(TokenCount { tokens, exact: true });
        }
    }
    let estimate = state
        .core()?
        .call("tokens.estimate", json!({ "text": format!("{memory}\n{prompt}") }))
        .await?;
    Ok(TokenCount {
        tokens: estimate["tokens"].as_u64().unwrap_or(0),
        exact: false,
    })
}

#[tauri::command]
async fn start_agent(app: AppHandle, state: State<'_, AppState>, args: StartAgentArgs) -> Result<StartedAgent, String> {
    let core = state.core()?;
    let tab_id = args.tab_id.clone();
    log::info!("Agent {tab_id} starts on {} ({}){}", args.provider, args.model, if args.plan_only { ", plan only" } else { "" });
    state.agents.clone().start(app, core, state.chatgpt.clone(), args).await.inspect_err(|error| log::warn!("Agent {tab_id} did not start: {error}"))
}

#[tauri::command]
async fn read_project_file(project_root: String, path: String) -> Result<files::OpenedFile, String> {
    files::read(&PathBuf::from(project_root), &path).await
}

#[tauri::command]
async fn write_project_file(project_root: String, path: String, content: String, expected_modified_ms: Option<u64>) -> Result<u64, String> {
    files::write(&PathBuf::from(project_root), &path, &content, expected_modified_ms).await
}

#[tauri::command]
async fn chatgpt_status(state: State<'_, AppState>) -> Result<chatgpt::Status, String> {
    Ok(chatgpt::status_of(state.chatgpt.load().await.as_ref()))
}

/// Opens the system browser for "Sign in with ChatGPT" and waits for the loopback redirect.
#[tauri::command]
async fn chatgpt_sign_in(app: AppHandle, state: State<'_, AppState>) -> Result<chatgpt::Status, String> {
    use tauri_plugin_opener::OpenerExt;
    chatgpt::sign_in(&state.chatgpt, |url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|error| format!("Cannot open the browser: {error}"))
    })
    .await
}

#[tauri::command]
async fn chatgpt_sign_out(state: State<'_, AppState>) -> Result<(), String> {
    chatgpt::sign_out(&state.chatgpt).await
}

#[tauri::command]
async fn chatgpt_models(state: State<'_, AppState>) -> Result<Vec<chatgpt::Model>, String> {
    let token = chatgpt::access_token(&state.chatgpt).await?;
    chatgpt::list_models(&token).await
}

/// The open-source models a local server (Ollama, LM Studio...) offers, by name.
#[tauri::command]
async fn local_models(server: String) -> Result<Vec<String>, String> {
    local_models::models(&server).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenCodeService {
    id: &'static str,
    name: &'static str,
    connected: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenCodeStatus {
    /// Where the `opencode` command is, if it is installed.
    path: Option<String>,
    /// AGENTCode can install it on this computer.
    installable: bool,
    services: Vec<OpenCodeService>,
}

/// OpenCode: whether it is installed, and which services have a key.
#[tauri::command]
async fn opencode_status() -> OpenCodeStatus {
    let connected = opencode_agent::connected();
    OpenCodeStatus {
        path: opencode_agent::resolve_cli(None).ok().map(|path| path.to_string_lossy().into_owned()),
        installable: managed::can_install("opencode"),
        services: opencode_agent::SERVICES.iter().map(|service| OpenCodeService { id: service.id, name: service.name, connected: connected.contains(&service.id) }).collect(),
    }
}

/// Saves a service's key in the operating system's credential store.
#[tauri::command]
async fn opencode_set_key(service: String, key: String) -> Result<(), String> {
    opencode_agent::set_key(&service, &key)
}

#[tauri::command]
async fn opencode_delete_key(service: String) -> Result<(), String> {
    opencode_agent::delete_key(&service)
}

/// The models of the services with a key, with their prices.
#[tauri::command]
async fn opencode_models() -> Result<Vec<opencode_agent::Model>, String> {
    let cli = opencode_agent::resolve_cli(None)?;
    opencode_agent::models(&cli).await
}

/// Ollama: a copy of the model with a context long enough for an agent.
#[tauri::command]
async fn local_longer_context(server: String, model: String) -> Result<local_models::LongerContext, String> {
    local_models::longer_context(&server, &model).await
}

#[tauri::command]
async fn stop_agent(state: State<'_, AppState>, tab_id: String) -> Result<bool, String> {
    Ok(state.agents.stop(&tab_id).await)
}

#[tauri::command]
async fn run_verification(
    app: AppHandle,
    state: State<'_, AppState>,
    project_root: String,
    tab_id: String,
    ignore_project_config: bool,
) -> Result<verify::VerifyOutcome, String> {
    let (cancel_sender, cancel_receiver) = tokio::sync::watch::channel(false);
    {
        let mut running = state.verifications.lock().await;
        if running.contains_key(&tab_id) {
            return Err("Verification is already running for this tab".to_string());
        }
        running.insert(tab_id.clone(), cancel_sender);
    }
    let request = verify::VerifyRequest {
        root: PathBuf::from(project_root),
        tab_id: tab_id.clone(),
        profiles_directory: state.profiles_directory.clone(),
        ignore_project_config,
    };
    let result = match state.core() {
        Ok(core) => verify::run_verification(app, core, &state.trust, request, cancel_receiver).await,
        Err(error) => Err(error),
    };
    state.verifications.lock().await.remove(&tab_id);
    result
}

#[tauri::command]
async fn cancel_verification(state: State<'_, AppState>, tab_id: String) -> Result<bool, String> {
    Ok(match state.verifications.lock().await.get(&tab_id) {
        Some(sender) => sender.send(true).is_ok(),
        None => false,
    })
}

/// Called from the trust dialog after the user has read the project's commands.
#[tauri::command]
async fn trust_project_config(state: State<'_, AppState>, project_root: String, hash: String) -> Result<(), String> {
    state.trust.trust(&PathBuf::from(project_root), &hash).await
}

/// Languages, steps and the editor language map for a project (the main folder, not a worktree).
#[tauri::command]
async fn detect_project(state: State<'_, AppState>, project_root: String) -> Result<Value, String> {
    let root = PathBuf::from(project_root);
    let core = state.core()?;
    verify::detect(&core, &root, &root, &state.profiles_directory, false).await
}

#[tauri::command]
async fn toolchain_status(state: State<'_, AppState>, project_root: String) -> Result<Vec<toolchain::ToolStatus>, String> {
    let core = state.core()?;
    toolchain::status(&core, &PathBuf::from(project_root), &state.profiles_directory).await
}

/// Build and Run, and Debug (`request.debug`): output, diagnostics and the exit arrive as run-*
/// events; a debug session adds debug-* events. `breakpoints`: project-relative path -> DAP
/// source breakpoints, set before the program starts.
#[tauri::command]
async fn run_start(app: AppHandle, state: State<'_, AppState>, request: run::RunRequest, breakpoints: Option<HashMap<String, Vec<Value>>>) -> Result<u64, String> {
    let context = run::RunContext { core: state.core()?, profiles_directory: state.profiles_directory.clone() };
    // One program at a time: a new run or debug session ends the debug session.
    state.debugger.stop().await;
    let debug = request.debug.then(|| run::DebugLaunch { manager: state.debugger.clone(), breakpoints: breakpoints.unwrap_or_default() });
    state.runs.start(context, state.trust.clone(), Arc::new(app), request, debug).await
}

/// A line for the program: the debugged one while a debug session runs.
#[tauri::command]
async fn run_input(state: State<'_, AppState>, text: String) -> Result<bool, String> {
    if state.debugger.active().await {
        return Ok(state.debugger.send_input(text).await);
    }
    Ok(state.runs.send_input(text).await)
}

/// End of input for the program (what Ctrl+D or Ctrl+Z does in a terminal).
#[tauri::command]
async fn run_close_input(state: State<'_, AppState>) -> Result<bool, String> {
    if state.debugger.active().await {
        return Ok(state.debugger.close_input().await);
    }
    Ok(state.runs.close_input().await)
}

#[tauri::command]
async fn run_stop(state: State<'_, AppState>) -> Result<bool, String> {
    // Stops the build of a Debug run too, before the debugger takes over.
    let stopped_run = state.runs.stop().await;
    let stopped_debug = state.debugger.stop().await;
    Ok(stopped_run || stopped_debug)
}

/// A DAP request of the Debug panel (threads, stackTrace, scopes, variables, evaluate, next,
/// stepIn, stepOut, continue, pause...): returns the response body.
#[tauri::command]
async fn debug_request(state: State<'_, AppState>, command: String, arguments: Value) -> Result<Value, String> {
    state.debugger.request(&command, arguments).await
}

/// The breakpoints of one file changed while debugging: returns them as the debugger placed them.
#[tauri::command]
async fn debug_set_breakpoints(state: State<'_, AppState>, path: String, breakpoints: Vec<Value>) -> Result<Value, String> {
    state.debugger.set_breakpoints(&path, breakpoints).await
}

#[tauri::command]
fn run_targets(project_root: String, profile: String, directory: String) -> Vec<run::Target> {
    run::known_targets(&PathBuf::from(project_root), &profile, &directory)
}

fn lsp_context(app: &AppHandle, state: &AppState) -> Result<lsp::LspContext, String> {
    Ok(lsp::LspContext { core: state.core()?, profiles_directory: state.profiles_directory.clone(), trust: state.trust.clone(), events: Arc::new(app.clone()) })
}

/// The language server for a document (started if needed), or why there is none.
#[tauri::command]
async fn lsp_open(app: AppHandle, state: State<'_, AppState>, project_root: String, path: String, language: String) -> Result<lsp::OpenOutcome, String> {
    let context = lsp_context(&app, &state)?;
    state.lsp.open(&context, &PathBuf::from(project_root), &path, &language).await
}

#[tauri::command]
async fn lsp_request(state: State<'_, AppState>, server: String, method: String, params: Value) -> Result<Value, String> {
    state.lsp.request(&server, &method, params).await
}

#[tauri::command]
async fn lsp_notify(state: State<'_, AppState>, server: String, method: String, params: Value) -> Result<(), String> {
    state.lsp.notify(&server, &method, params).await
}

#[tauri::command]
async fn lsp_stop(app: AppHandle, state: State<'_, AppState>, server: String) -> Result<(), String> {
    let context = lsp_context(&app, &state)?;
    state.lsp.stop(&context, &server).await;
    Ok(())
}

#[tauri::command]
async fn lsp_stop_all(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let context = lsp_context(&app, &state)?;
    state.lsp.stop_all(&context).await;
    Ok(())
}

/// After CMakeLists.txt is saved: clangd gets CMake's include paths again.
#[tauri::command]
async fn lsp_refresh_compile_commands(app: AppHandle, state: State<'_, AppState>, project_root: String) -> Result<(), String> {
    let context = lsp_context(&app, &state)?;
    state.lsp.refresh_compile_commands(&context, &PathBuf::from(project_root)).await;
    Ok(())
}

/// The user lets a tool run this project's code when a file is opened, now and later: CMake (for
/// clangd's include paths) or a language server that builds the project.
#[tauri::command]
async fn lsp_allow(app: AppHandle, state: State<'_, AppState>, project_root: String, tool: String) -> Result<(), String> {
    let context = lsp_context(&app, &state)?;
    let root = PathBuf::from(project_root);
    state.trust.allow(&tool, &root).await?;
    if tool == "cmake" {
        state.lsp.refresh_compile_commands(&context, &root).await;
    }
    Ok(())
}

/// A file outside the project that go to definition points to (a system header), read-only.
#[tauri::command]
fn read_external_file(path: String) -> Result<String, String> {
    lsp::read_external(&path)
}

/// Installs a missing tool: its install command in a terminal window, its download page, or an
/// install into AGENTCode's tools folder (progress as "tool-install" events). `version` updates a
/// language server AGENTCode installed; the running one is stopped so the new one starts.
/// Returns "terminal", "page" or "installed".
#[tauri::command]
async fn install_tool(app: AppHandle, state: State<'_, AppState>, tool: String, version: Option<String>) -> Result<String, String> {
    log::info!("Installing {tool}{}", version.as_deref().map(|version| format!(" {version}")).unwrap_or_default());
    let outcome = toolchain::install(&tool, version.as_deref(), Arc::new(app.clone())).await.inspect_err(|error| log::warn!("Installing {tool} failed: {error}"))?;
    match outcome {
        toolchain::InstallOutcome::Terminal => Ok("terminal".into()),
        toolchain::InstallOutcome::Installed => {
            if let Ok(context) = lsp_context(&app, &state) {
                state.lsp.stop_named(&context, &tool).await;
            }
            Ok("installed".into())
        }
        toolchain::InstallOutcome::Page(page) => {
            use tauri_plugin_opener::OpenerExt;
            app.opener().open_url(page, None::<&str>).map_err(|error| format!("Cannot open the browser: {error}"))?;
            Ok("page".into())
        }
    }
}

/// An inline suggestion (ghost text) at the cursor, from Claude Haiku with the Anthropic key. None
/// when the file must not be sent, nothing fits, or the call was cancelled.
#[tauri::command]
async fn inline_complete(state: State<'_, AppState>, request: inline::InlineRequest) -> Result<Option<inline::InlineSuggestion>, String> {
    let key = secrets::get_api_key(ANTHROPIC_PROVIDER)?.ok_or("Add your Anthropic API key in Settings to get inline suggestions")?;
    let prices = state.core()?.call("pricing.list", json!({})).await?;
    let model = prices["models"].as_array().into_iter().flatten().find(|model| model["id"] == inline::MODEL).ok_or("No price is known for the inline model")?;
    let prices = inline::Prices { input: model["input_per_million"].as_f64().unwrap_or(0.0), output: model["output_per_million"].as_f64().unwrap_or(0.0) };
    inline::complete(&state.inline, &key, prices, request).await
}

/// A newer keystroke: the inline suggestion in flight is dropped.
#[tauri::command]
fn inline_cancel(state: State<'_, AppState>, request_id: String) {
    state.inline.cancel(&request_id);
}

/// Deletes a language server AGENTCode installed, after stopping it.
#[tauri::command]
async fn remove_tool(app: AppHandle, state: State<'_, AppState>, tool: String) -> Result<(), String> {
    if let Ok(context) = lsp_context(&app, &state) {
        state.lsp.stop_named(&context, &tool).await;
    }
    managed::remove(&tool)
}

/// Newer versions of the language servers AGENTCode installed (looked up at most once a day
/// unless `force`).
#[tauri::command]
async fn tool_updates(force: bool) -> Vec<managed::Update> {
    managed::updates(force).await
}

#[tauri::command]
fn profiles_directory(state: State<'_, AppState>) -> String {
    state.profiles_directory.to_string_lossy().into_owned()
}

/// A terminal with the user's shell in the project folder; its output arrives as "terminal-output".
#[tauri::command]
fn terminal_open(app: AppHandle, state: State<'_, AppState>, cwd: String, cols: u16, rows: u16) -> Result<u32, String> {
    state.terminals.open(Arc::new(app), &PathBuf::from(cwd), cols, rows)
}

#[tauri::command]
fn terminal_write(state: State<'_, AppState>, id: u32, data: String) -> Result<(), String> {
    state.terminals.write(id, &data)
}

#[tauri::command]
fn terminal_resize(state: State<'_, AppState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    state.terminals.resize(id, cols, rows)
}

#[tauri::command]
fn terminal_close(state: State<'_, AppState>, id: u32) {
    state.terminals.close(id);
}

#[tauri::command]
async fn git_branch(project_root: String) -> Option<String> {
    git::current_branch(&PathBuf::from(project_root)).await
}

/// Whether agents can work in the project: "ready", "empty" (no commit), "none" (not a git
/// repository) or "missing" (no git).
#[tauri::command]
async fn git_state(project_root: String) -> git::RepositoryState {
    git::repository_state(&PathBuf::from(project_root)).await
}

/// Sets the project up for agents: git init, a .gitignore and a first commit. Returns its files.
#[tauri::command]
async fn git_set_up(project_root: String, ignore_dirs: Vec<String>) -> Result<usize, String> {
    let root = PathBuf::from(project_root);
    log::info!("Setting up git in {}", root.display());
    git::set_up(&root, &ignore_dirs).await
}

/// The project's branches, for the branch menu.
#[tauri::command]
async fn git_branches(project_root: String) -> Result<Vec<git::Branch>, String> {
    git::branches(&PathBuf::from(project_root)).await
}

/// Switches the project to a branch (`create`: a new one from the current commit); returns the
/// branch it is on now.
#[tauri::command]
async fn git_switch_branch(project_root: String, name: String, create: bool) -> Result<String, String> {
    git::switch_branch(&PathBuf::from(project_root), &name, create).await
}

#[tauri::command]
async fn changed_files(project_root: String, tab_id: String) -> Result<Vec<git::ChangedFile>, String> {
    let root = PathBuf::from(project_root);
    git::gather_commits(&root, &tab_id).await?;
    git::changed_files(&git::worktree_path(&root, &tab_id)).await
}

/// Undoes what an agent changed outside the files and folders the user gave it.
#[tauri::command]
async fn undo_outside_scope(project_root: String, tab_id: String, scope: Vec<String>) -> Result<Vec<String>, String> {
    let root = PathBuf::from(project_root);
    git::gather_commits(&root, &tab_id).await?;
    let worktree = git::worktree_path(&root, &tab_id);
    if !worktree.exists() {
        return Ok(Vec::new());
    }
    git::undo_outside_scope(&worktree, &scope).await
}

async fn cleanup_tab(root: &std::path::Path, tab_id: &str) -> Result<(), String> {
    git::remove_worktree(root, tab_id).await?;
    let _ = tokio::fs::remove_dir_all(git::data_directory(root).join("builds").join(tab_id)).await;
    Ok(())
}

/// Copies an agent's changes into the project. The agent stays: its accepted changes become
/// its starting point for the next message.
#[tauri::command]
async fn accept_agent(project_root: String, tab_id: String, agent: String, title: String, force: bool) -> Result<git::ApplyResult, String> {
    let root = PathBuf::from(project_root);
    git::gather_commits(&root, &tab_id).await?;
    let worktree = git::worktree_path(&root, &tab_id);
    let result = git::apply_to_root(&root, &worktree, force).await?;
    if result.conflicts.is_empty() {
        git::commit_worktree(&worktree).await?;
        git::remember_starting_point(&root, &tab_id).await?;
        pulls::accepted(&root, &tab_id, &agent, &title, result.applied.clone()).await?;
    }
    Ok(result)
}

/// What merging or pushing an agent's pull request would do: the branch it goes into, origin,
/// whether gh is installed, and the git identity the commits carry.
#[tauri::command]
async fn pull_plan(project_root: String, tab_id: String) -> Result<pulls::Plan, String> {
    pulls::plan(&PathBuf::from(project_root), &tab_id).await
}

/// Merges an agent's pull request into the project's branch, and pushes it when asked.
#[tauri::command]
async fn pull_merge(state: State<'_, AppState>, project_root: String, tab_id: String, agent: String, title: String, push: bool) -> Result<pulls::Merged, String> {
    state.agents.stop(&tab_id).await;
    let root = PathBuf::from(project_root);
    let merged = pulls::merge(&root, &tab_id, &agent, &title, push).await?;
    let _ = review::forget(&root, &tab_id).await;
    Ok(merged)
}

/// Pushes an agent's branch and opens a pull request for it on GitHub.
#[tauri::command]
async fn pull_github(state: State<'_, AppState>, project_root: String, tab_id: String, agent: String, title: String, body: String) -> Result<pulls::Record, String> {
    state.agents.stop(&tab_id).await;
    let root = PathBuf::from(project_root);
    let record = pulls::open_on_github(&root, &tab_id, &agent, &title, &body).await?;
    let _ = review::forget(&root, &tab_id).await;
    Ok(record)
}

/// A pull request's page on GitHub, in the browser (only github.com pages).
#[tauri::command]
fn open_github_page(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !url.starts_with("https://github.com/") {
        return Err("Only github.com pages open from here".to_string());
    }
    app.opener().open_url(url, None::<&str>).map_err(|error| format!("Cannot open the browser: {error}"))
}

/// Asks an agent to review a pull request; progress and the result arrive as "review-event".
#[tauri::command]
async fn review_start(app: AppHandle, state: State<'_, AppState>, request: review::ReviewRequest) -> Result<(), String> {
    let tab_id = request.tab_id.clone();
    let events: review::ReviewEvents = Arc::new(move |kind, payload| {
        let _ = app.emit("review-event", json!({ "tabId": tab_id, "kind": kind, "payload": payload }));
    });
    state.reviews.start(request, state.chatgpt.clone(), events).await
}

#[tauri::command]
async fn review_stop(state: State<'_, AppState>, tab_id: String) -> Result<bool, String> {
    Ok(state.reviews.stop(&tab_id).await)
}

/// The project's reviews (each marked outdated when its changes changed since), and the pull
/// requests being reviewed now.
#[tauri::command]
async fn reviews_load(state: State<'_, AppState>, project_root: String) -> Result<Value, String> {
    let reviews = review::load(&PathBuf::from(project_root)).await;
    Ok(json!({ "reviews": reviews, "running": state.reviews.running().await }))
}

/// The user dismissed a note, sent it to the author, or answered a question.
#[tauri::command]
async fn review_note(project_root: String, tab_id: String, note: u32, status: String, answer: Option<String>) -> Result<(), String> {
    review::update_note(&PathBuf::from(project_root), &tab_id, note, &status, answer).await
}

/// Whether the project's Backlog.md tasks can be shown: the command, the folder, the statuses.
#[tauri::command]
async fn backlog_status(project_root: String) -> backlog::Status {
    backlog::status(&PathBuf::from(project_root)).await
}

/// Sets Backlog.md up in the project (its backlog/ folder).
#[tauri::command]
async fn backlog_init(project_root: String, name: String) -> Result<(), String> {
    backlog::init(&PathBuf::from(project_root), &name).await
}

#[tauri::command]
async fn backlog_tasks(project_root: String) -> Result<Value, String> {
    backlog::tasks(&PathBuf::from(project_root)).await
}

#[tauri::command]
async fn backlog_task(project_root: String, id: String) -> Result<Value, String> {
    backlog::task(&PathBuf::from(project_root), &id).await
}

#[tauri::command]
async fn backlog_create(project_root: String, title: String, description: String, criteria: Vec<String>, priority: Option<String>) -> Result<String, String> {
    backlog::create(&PathBuf::from(project_root), &title, &description, &criteria, priority.as_deref()).await
}

/// Moves a task to a status, with who it is given to, notes, or its final summary.
#[tauri::command]
async fn backlog_update(project_root: String, id: String, status: String, assignee: Option<String>, notes: Option<String>, summary: Option<String>) -> Result<(), String> {
    backlog::update(&PathBuf::from(project_root), &id, &status, assignee.as_deref(), notes.as_deref(), summary.as_deref()).await
}

/// The pull requests merged, accepted or sent to GitHub, newest first.
#[tauri::command]
async fn pull_history(project_root: String) -> Vec<pulls::Record> {
    pulls::history_now(&PathBuf::from(project_root)).await
}

/// Throws away an agent's changes since the last accepted ones; the agent and its chat stay.
#[tauri::command]
async fn reset_agent_changes(state: State<'_, AppState>, project_root: String, tab_id: String) -> Result<(), String> {
    git::validate_tab_id(&tab_id)?;
    state.agents.stop(&tab_id).await;
    let root = PathBuf::from(project_root);
    let worktree = git::worktree_path(&root, &tab_id);
    if worktree.exists() {
        git::gather_commits(&root, &tab_id).await?;
        git::reset_worktree(&worktree).await?;
    }
    state.reviews.stop(&tab_id).await;
    review::forget(&root, &tab_id).await
}

/// The project's agents (names, models, skills, chats), kept in .agentic_ide/agents.json.
#[tauri::command]
fn agents_load(project_root: String) -> Result<Value, String> {
    let file = git::data_directory(&PathBuf::from(project_root)).join("agents.json");
    match std::fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str(&text).map_err(|error| format!("{} is damaged: {error}", file.display())),
        Err(_) => Ok(Value::Array(Vec::new())),
    }
}

#[tauri::command]
async fn agents_save(project_root: String, agents: Value) -> Result<(), String> {
    let root = PathBuf::from(project_root);
    git::ensure_data_directory(&root).await?;
    let file = git::data_directory(&root).join("agents.json");
    let temporary = file.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&agents).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())
}

/// The user's own skills and their edits to the built-in ones, kept in the app's data folder
/// (skills.json next to the profiles folder), so they are there in every project.
fn user_skills_file(state: &AppState) -> PathBuf {
    state.profiles_directory.parent().map(|folder| folder.join("skills.json")).unwrap_or_else(|| state.profiles_directory.join("skills.json"))
}

#[tauri::command]
fn user_skills_load(state: State<'_, AppState>) -> Result<Value, String> {
    let file = user_skills_file(&state);
    match std::fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str(&text).map_err(|error| format!("{} is damaged: {error}", file.display())),
        Err(_) => Ok(json!({ "custom": [], "overrides": {} })),
    }
}

#[tauri::command]
fn user_skills_save(state: State<'_, AppState>, skills: Value) -> Result<(), String> {
    let file = user_skills_file(&state);
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let temporary = file.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&skills).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, text).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &file).map_err(|error| error.to_string())
}

/// A language profile to edit: the user's copy, or the built-in text to start one from.
#[tauri::command]
async fn profile_open(state: State<'_, AppState>, id: String) -> Result<profile_files::ProfileFile, String> {
    profile_files::open(&*state.core()?, &state.profiles_directory, &id).await
}

#[tauri::command]
async fn profile_save(state: State<'_, AppState>, id: String, content: String) -> Result<(), String> {
    profile_files::save(&*state.core()?, &state.profiles_directory, &id, &content).await
}

#[tauri::command]
fn profile_reset(state: State<'_, AppState>, id: String) -> Result<(), String> {
    profile_files::reset(&state.profiles_directory, &id)
}

/// Every profile (built-in and the user's), with the file each came from; "custom" when the
/// user's profiles folder has it.
#[tauri::command]
async fn profiles_list(state: State<'_, AppState>) -> Result<Value, String> {
    let mut list = state.core()?.call("profiles.list", json!({ "profiles_dir": state.profiles_directory })).await?;
    for profile in list["profiles"].as_array_mut().into_iter().flatten() {
        let source = profile["source"].as_str().unwrap_or("");
        let custom = !source.is_empty() && state.profiles_directory.join(source).is_file();
        profile["custom"] = Value::Bool(custom);
    }
    Ok(list)
}

#[tauri::command]
async fn discard_agent(state: State<'_, AppState>, project_root: String, tab_id: String) -> Result<(), String> {
    state.agents.stop(&tab_id).await;
    if let Some(sender) = state.verifications.lock().await.get(&tab_id) {
        let _ = sender.send(true);
    }
    state.reviews.stop(&tab_id).await;
    let root = PathBuf::from(project_root);
    let _ = review::forget(&root, &tab_id).await;
    cleanup_tab(&root, &tab_id).await
}

/// AGENTCode.log in the app's log folder (Settings > About opens it), for bug reports. It records
/// what the app did and what failed, never keys or the text of files and prompts. Kept to three
/// files of 5 MB.
fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir { file_name: Some("AGENTCode".into()) }),
        ])
        .level(log::LevelFilter::Info)
        // Libraries that log every request stay at warnings.
        .level_for("reqwest", log::LevelFilter::Warn)
        .level_for("hyper", log::LevelFilter::Warn)
        .level_for("tao", log::LevelFilter::Warn)
        .max_file_size(5_000_000)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .build()
}

/// Opens the folder with AGENTCode.log, for attaching it to a bug report.
#[tauri::command]
fn open_log_folder(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let folder = app.path().app_log_dir().map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let text = folder.to_string_lossy().into_owned();
    app.opener().open_path(&text, None::<&str>).map_err(|error| format!("Cannot open {text}: {error}"))?;
    Ok(text)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything looks for a program.
    #[cfg(target_os = "macos")]
    toolchain::adopt_login_shell_path();
    tauri::Builder::default()
        // First, so the other plugins' start-up is in the log too.
        .plugin(log_plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            log::info!("AGENTCode {} on {} {}", env!("AGENTCODE_VERSION"), std::env::consts::OS, std::env::consts::ARCH);
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            let core = match core_bridge::locate_core() {
                Some(path) => tauri::async_runtime::block_on(CoreBridge::spawn(path)).map(Arc::new),
                None => Err("agentcore was not found. Build it with `npm run build:core`.".to_string()),
            };
            if let Err(error) = &core {
                log::error!("The core did not start: {error}");
            }
            let data_directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
            let profiles_directory = data_directory.join("profiles");
            let _ = std::fs::create_dir_all(&profiles_directory);
            app.manage(AppState {
                core,
                agents: Arc::new(AgentManager::new(profiles_directory.clone())),
                chatgpt: Arc::new(chatgpt::Store::new(&data_directory)),
                trust: Arc::new(trust::TrustStore::new(&data_directory)),
                runs: run::RunManager::default(),
                debugger: Arc::new(debug::DebugManager::default()),
                reviews: Arc::new(review::ReviewManager::default()),
                lsp: lsp::LspManager::default(),
                terminals: terminal::TerminalManager::default(),
                inline: inline::InlineState::default(),
                profiles_directory,
                verifications: tokio::sync::Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_call,
            api_key_status,
            set_api_key,
            delete_api_key,
            count_prompt_tokens,
            start_agent,
            stop_agent,
            run_verification,
            cancel_verification,
            trust_project_config,
            detect_project,
            toolchain_status,
            profiles_directory,
            run_start,
            run_input,
            run_close_input,
            run_stop,
            run_targets,
            debug_request,
            debug_set_breakpoints,
            install_tool,
            remove_tool,
            inline_complete,
            inline_cancel,
            tool_updates,
            lsp_open,
            lsp_request,
            lsp_notify,
            lsp_stop,
            lsp_stop_all,
            lsp_refresh_compile_commands,
            lsp_allow,
            read_external_file,
            changed_files,
            git_branch,
            git_branches,
            git_state,
            git_set_up,
            git_switch_branch,
            terminal_open,
            terminal_write,
            terminal_resize,
            terminal_close,
            reset_agent_changes,
            undo_outside_scope,
            open_log_folder,
            agents_load,
            agents_save,
            profile_open,
            profile_save,
            profile_reset,
            profiles_list,
            user_skills_load,
            user_skills_save,
            accept_agent,
            pull_plan,
            pull_merge,
            pull_github,
            pull_history,
            open_github_page,
            review_start,
            backlog_status,
            backlog_init,
            backlog_tasks,
            backlog_task,
            backlog_create,
            backlog_update,
            review_stop,
            reviews_load,
            review_note,
            discard_agent,
            chatgpt_status,
            chatgpt_sign_in,
            chatgpt_sign_out,
            chatgpt_models,
            local_models,
            local_longer_context,
            opencode_status,
            opencode_set_key,
            opencode_delete_key,
            opencode_models,
            read_project_file,
            write_project_file
        ])
        .build(tauri::generate_context!())
        .expect("error while running AGENTCode")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<AppState>();
                tauri::async_runtime::block_on(state.lsp.kill_all());
                tauri::async_runtime::block_on(state.debugger.stop());
                state.terminals.close_all();
                // Agents, verifications and the program started with Run.
                process::kill_all_trees();
            }
        });
}
