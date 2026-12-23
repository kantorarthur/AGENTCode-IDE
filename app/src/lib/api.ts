// Typed wrappers around the Tauri commands and the C++ core protocol.

import { invoke } from "@tauri-apps/api/core";

export interface ProjectFile {
  path: string;
  bytes: number;
  tokens: number;
  /** A source file of a detected language: read and counted in the token estimate. */
  counted: boolean;
}

export interface Toolchain {
  project_name: string;
  cxx_standard: string;
  uses_cmake: boolean;
  has_compile_commands: boolean;
  has_clang_format: boolean;
  has_claude_md: boolean;
}

export interface ScannedLanguage {
  id: string;
  name: string;
  directory: string;
  version: string;
}

export interface ProjectScan {
  files: ProjectFile[];
  total_bytes: number;
  total_lines: number;
  estimated_tokens: number;
  skipped_files: number;
  languages: ScannedLanguage[];
  extensions: string[];
  toolchain: Toolchain;
}

/** A language the core recognised, from its profile (core/profiles/*.json). */
export interface DetectedLanguage {
  id: string;
  name: string;
  directory: string;
  variant: string;
  version: string;
  monaco_language: string;
  /** Recognised by its source files: the project has no build file, so verification has no steps. */
  from_files_only?: boolean;
  /** The project's Build and Run rule for this platform; null when the profile has none. */
  run: { targets?: "cmake" } | null;
}

/** How to run a single file, from one profile's run.file rules. */
export interface RunFileRule {
  profile: string;
  name: string;
  extensions: string[];
}

export interface RunTarget {
  name: string;
  path: string;
}

export interface RunRequest {
  projectRoot: string;
  mode: "file" | "project";
  file: string | null;
  profile: string | null;
  directory: string;
  target: string | null;
  buildOnly: boolean;
  /** Build, then start the program in the debugger. */
  debug?: boolean;
}

/** A breakpoint as the debugger receives it (Debug Adapter Protocol SourceBreakpoint). */
export interface SourceBreakpoint {
  line: number;
  condition?: string;
}

/** A breakpoint as the debugger placed it. */
export interface DapBreakpoint {
  id?: number;
  verified: boolean;
  line?: number;
  message?: string;
}

export interface RunDiagnostic {
  file: string;
  line: number;
  column: number;
  level: "error" | "warning" | "note";
  message: string;
}

export type RunPhase = "exited" | "built" | "build-failed" | "stopped" | "error";

export interface RunExit {
  runId: number;
  phase: RunPhase;
  code: number | null;
  durationMs: number;
  message?: string;
}

/** ready: a repository with a commit; empty: no commit yet; none: not a repository; missing: no git. */
export type GitState = "ready" | "empty" | "none" | "missing";

export interface Detection {
  languages: DetectedLanguage[];
  agent_commands: string[];
  scan: { extensions: string[]; file_names: string[]; ignore_dirs: string[] };
  /** File extension (".rs") to editor language ("rust"), from every profile. */
  monaco: Record<string, string>;
  config: { present: boolean; error: string; commands: string[] };
  run_files: RunFileRule[];
  profile_errors: string[];
}

export interface LintIssue {
  rule: string;
  severity: "warning" | "info";
  message: string;
  suggestion: string;
}

export interface LintResult {
  task_kind: string;
  issues: LintIssue[];
}

export interface ForecastAgent {
  overhead_tokens?: number;
  prompt_cache?: boolean;
  pricing?: { input_per_million: number; output_per_million: number };
}

export interface Forecast {
  model: string;
  task_kind: string;
  prompt_tokens: number;
  input_tokens_low: number;
  input_tokens_high: number;
  output_tokens_low: number;
  output_tokens_high: number;
  cost_low: number;
  cost_high: number;
  sample_count: number;
  from_history: boolean;
}

export interface SkillInfo {
  id: string;
  name: string;
  summary: string;
  /** Exactly the SKILL.md written to .claude/skills/<id>/ for the agents. */
  content: string;
  /** The line added to CLAUDE.md and AGENTS.md when the skill is on. */
  memory_line: string;
  /** Language profile ids the skill is meant for; empty means any project. */
  only_for: string[];
}

/** The user's skills and edits to built-in ones (skills.json in the app's data folder). */
export interface UserSkills {
  custom: SkillInfo[];
  /** Built-in skill id -> the edited name, summary and text. */
  overrides: Record<string, { name: string; summary: string; content: string }>;
  /** Built-in skill ids the user deleted: they are not shown anywhere until restored. */
  hidden?: string[];
}

export interface SkillApplyResult {
  written: string[];
  removed: string[];
  kept_modified: string[];
  claude_md_changed: boolean;
}

export interface CoreInfo {
  version: string;
  scan_backend: string;
  hardware_threads: number;
}

export interface TokenCount {
  tokens: number;
  exact: boolean;
}

export type StepStatus = "pass" | "warn" | "fail" | "skipped" | "missing";

export interface StepResult {
  /** "profile:directory:step", unique within one verification. */
  key: string;
  /** Language and folder, like "Rust · backend". */
  group: string;
  name: string;
  status: StepStatus;
  summary: string;
  detail: unknown;
}

export interface PlanEntry {
  key: string;
  group: string;
  name: string;
  caption: string;
  optional: boolean;
}

export interface TrustRequest {
  hash: string;
  commands: string[];
}

export interface VerifyOutcome {
  needsTrust: TrustRequest | null;
  steps: StepResult[];
  warnings: string[];
}

export interface VerifyPlanEvent {
  tabId: string;
  steps: PlanEntry[];
}

export interface VerifyProgressEvent {
  tabId: string;
  step: StepResult;
}

export interface ToolStatus {
  tool: string;
  found: boolean;
  path: string | null;
  version: string | null;
  hint: string;
  neededBy: string[];
  optional: boolean;
  installable: boolean;
  /** The version AGENTCode installed, when the copy in use is its own: Update and Remove apply. */
  managedVersion: string | null;
}

/** The code around the cursor, for an inline suggestion. */
export interface InlineRequest {
  requestId: string;
  projectRoot: string;
  path: string;
  language: string;
  /** Whole lines before the cursor's line. */
  before: string;
  /** The cursor's line up to the cursor. */
  lineBefore: string;
  /** The rest of the line and the lines after it. */
  after: string;
  symbols: string;
}

export interface InlineSuggestion {
  text: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  milliseconds: number;
}

/** A newer version of a language server AGENTCode installed. */
export interface ToolUpdate {
  tool: string;
  installed: string;
  latest: string;
}

export interface MissingTool {
  tool: string;
  hint: string;
  installable: boolean;
}

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  original: string;
  modified: string;
  too_large: boolean;
}

/** A branch of the project (agents' branches are not listed). */
export interface GitBranch {
  /** "main", or "origin/feature" for a branch only on a remote. */
  name: string;
  remote: boolean;
  current: boolean;
  subject: string;
  /** When its last commit was made, as git says it ("3 days ago"). */
  when: string;
  ahead: number;
  behind: number;
}

/** One note of a review: "problem" (probably wrong), "question" (an assumption to confirm), "fine". */
export interface ReviewNote {
  id: number;
  kind: "problem" | "question" | "fine";
  file: string | null;
  /** In the new version of the file. */
  line: number | null;
  text: string;
  status: "open" | "dismissed" | "sent" | "answered";
  answer: string | null;
}

/** A pull request's review by another agent (see review.rs). */
export interface Review {
  tabId: string;
  reviewer: string;
  model: string;
  verdict: "problems" | "looksRight";
  summary: string;
  notes: ReviewNote[];
  diffHash: string;
  costUsd: number | null;
  at: number;
  /** The agent's changes changed after this review. */
  outdated: boolean;
}

export interface ReviewRequest {
  projectRoot: string;
  tabId: string;
  author: string;
  task: string;
  reviewer: string;
  provider: string;
  model: string;
  instructions: string;
  cliPath: string | null;
  codexPath: string | null;
  /** Open-source reviewers: the model server's address. */
  localServer?: string | null;
}

export interface OpenCodeStatus {
  /** Where the opencode command is; null when it is not installed. */
  path: string | null;
  installable: boolean;
  services: { id: string; name: string; connected: boolean }[];
}

export interface OpenCodeModel {
  /** "<service>/<model>", as OpenCode names it. */
  id: string;
  name: string;
  service: string;
  /** Dollars per million tokens. */
  inputCost: number;
  outputCost: number;
  context: number;
  released: string;
}

/** Whether the project's Backlog.md tasks can be shown (see backlog.rs). */
export interface BacklogStatus {
  installed: boolean;
  initialized: boolean;
  /** First to last, e.g. "To Do", "In Progress", "Done". */
  statuses: string[];
}

/** A task as Backlog.md lists it (`backlog task list --json`, schema 1); the view adds the rest. */
export interface BacklogTask {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  assignees: string[];
  labels: string[];
  acceptanceCriteriaCount: number;
  acceptanceCriteriaCompleted: number;
  ordinal: number | null;
  createdAt: string | null;
  description?: string;
  acceptanceCriteria?: { index: number; text: string; checked: boolean }[];
}

/** What merging an agent's pull request would do (see pulls.rs). */
export interface PullPlan {
  /** The branch the project is on; null when HEAD is detached. */
  target: string | null;
  branch: string;
  remote: string | null;
  githubCli: boolean;
  identity: string | null;
}

/** A pull request merged into the project, accepted into its files, or opened on GitHub. */
export interface PullRecord {
  tabId: string;
  agent: string;
  title: string;
  branch: string;
  target: string;
  outcome: "merged" | "accepted" | "github";
  commit: string;
  pushed: boolean;
  url: string | null;
  files: string[];
  at: number;
  /** Accepted: some of its files are not committed yet, so it can still be merged. */
  uncommitted: boolean;
}

export interface PullMerged {
  record: PullRecord;
  /** Merged, but the push failed: git's reason. */
  pushError: string | null;
}

export interface ApplyResult {
  applied: string[];
  conflicts: string[];
}

export interface AgentEvent {
  tabId: string;
  kind: "message" | "activity" | "helper" | "result" | "stderr" | "exited" | "stopped" | "error" | "session";
  payload: unknown;
}

/** Provider-neutral end of a run ("result" events). Claude runs report it inside "message" instead. */
export interface RunResult {
  success: boolean;
  text: string;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  costUsd: number;
}

export interface OpenedFile {
  path: string;
  content: string;
  modifiedMs: number;
  /** Binary, not UTF-8 or cut at 5 MB: shown, but saving would damage the file. */
  readOnly: boolean;
  note: string | null;
}

/** A language server ready for a document (the frontend then sends didOpen). */
export interface LspOpened {
  kind: "ready";
  server: string;
  name: string;
  rootUri: string;
  projectUri: string;
  uri: string;
  capabilities: Record<string, any>;
}

/** The profile names a language server that is not installed. */
export interface LspMissing {
  kind: "missing";
  tool: string;
  hint: string;
  installable: boolean;
  language: string;
}

/** "untrusted": starting `tool` would run the project's code, which the user has not allowed. */
export type LspOpenOutcome = LspOpened | LspMissing | { kind: "none" } | { kind: "untrusted"; tool: string };

export interface ChatGPTStatus {
  connected: boolean;
  email: string | null;
  planUsage: boolean;
}

export interface ChatGPTModel {
  slug: string;
  displayName: string;
}

export interface StartAgentArgs {
  tabId: string;
  provider: string;
  model: string;
  prompt: string;
  projectRoot: string;
  planOnly: boolean;
  promptTokens: number;
  cliPath: string | null;
  codexPath: string | null;
  /** Claude: the agent's conversation; resume after its first message. */
  sessionId?: string | null;
  resume?: boolean;
  /** Claude: what the conversation had cost before this message, as the CLI counts it. */
  sessionCostUsd?: number | null;
  /** Codex: the thread to continue. */
  threadId?: string | null;
  /** The agent's skills, added to its system prompt. */
  instructions?: string;
  /** Open-source models: the model server's address, such as http://localhost:11434/v1. */
  localServer?: string | null;
}

/** A language profile to edit: the user's copy, or the built-in text to start one from. */
export interface ProfileFile {
  id: string;
  path: string;
  content: string;
  custom: boolean;
  builtin: boolean;
}

export interface ProfileSummary {
  id: string;
  name: string;
  source: string;
  extensions: string[];
  /** The user's copy in the profiles folder replaces (or adds) this language. */
  custom: boolean;
}

function core<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>("core_call", { method, params });
}

export const api = {
  coreInfo: () => core<CoreInfo>("core.info"),
  scanProject: (root: string, profilesDir: string) => core<ProjectScan>("project.scan", { root, profiles_dir: profilesDir }),
  lintPrompt: (prompt: string, languages: string[], extensions: string[], knownFiles: string[]) =>
    core<LintResult>("prompt.lint", { prompt, languages, extensions, known_files: knownFiles }),
  /** `agent`: the agent's own tokens in every request, whether its provider caches context, and
   *  prices for models the core has no price list for (OpenCode's). */
  forecast: (root: string, model: string, prompt: string, promptTokens: number, agent: ForecastAgent = {}) =>
    core<Forecast>("forecast.run", { root, model, prompt, prompt_tokens: promptTokens, ...agent }),
  skillsCatalog: () => core<{ skills: SkillInfo[] }>("skills.catalog"),
  skillsInstalled: (root: string) => core<{ installed: string[] }>("skills.installed", { root }),
  applySkills: (root: string, enabled: string[], cxxStandard: string) =>
    core<SkillApplyResult>("skills.apply", { root, enabled, cxx_standard: cxxStandard }),

  apiKeyStatus: (provider: string) => invoke<boolean>("api_key_status", { provider }),
  setApiKey: (provider: string, key: string) => invoke<void>("set_api_key", { provider, key }),
  deleteApiKey: (provider: string) => invoke<void>("delete_api_key", { provider }),
  countPromptTokens: (projectRoot: string, model: string, prompt: string) =>
    invoke<TokenCount>("count_prompt_tokens", { projectRoot, model, prompt }),
  startAgent: (args: StartAgentArgs) => invoke<{ worktree: string | null }>("start_agent", { args }),
  stopAgent: (tabId: string) => invoke<boolean>("stop_agent", { tabId }),
  runVerification: (projectRoot: string, tabId: string, ignoreProjectConfig: boolean) =>
    invoke<VerifyOutcome>("run_verification", { projectRoot, tabId, ignoreProjectConfig }),
  cancelVerification: (tabId: string) => invoke<boolean>("cancel_verification", { tabId }),
  trustProjectConfig: (projectRoot: string, hash: string) => invoke<void>("trust_project_config", { projectRoot, hash }),
  detectProject: (projectRoot: string) => invoke<Detection>("detect_project", { projectRoot }),
  toolchainStatus: (projectRoot: string) => invoke<ToolStatus[]>("toolchain_status", { projectRoot }),
  profilesDirectory: () => invoke<string>("profiles_directory"),
  /** `breakpoints` (project-relative path -> breakpoints) are set before a debugged program starts. */
  runStart: (request: RunRequest, breakpoints?: Record<string, SourceBreakpoint[]>) => invoke<number>("run_start", { request, breakpoints: breakpoints ?? null }),
  /** A Debug Adapter Protocol request to the debugger (threads, stackTrace, variables, next…): its response body. */
  debugRequest: <T = any>(command: string, args: Record<string, unknown> = {}) => invoke<T>("debug_request", { command, arguments: args }),
  /** The breakpoints of one file changed while debugging: the debugger's answer (DAP setBreakpoints). */
  debugSetBreakpoints: (path: string, breakpoints: SourceBreakpoint[]) => invoke<{ breakpoints: DapBreakpoint[] }>("debug_set_breakpoints", { path, breakpoints }),
  runInput: (text: string) => invoke<boolean>("run_input", { text }),
  runCloseInput: () => invoke<boolean>("run_close_input"),
  runStop: () => invoke<boolean>("run_stop"),
  /** "terminal": the install command runs in a new window; "page": the download page opened; "installed": downloaded by the IDE. */
  /** `version` updates a language server AGENTCode installed. */
  installTool: (tool: string, version?: string) => invoke<"terminal" | "page" | "installed">("install_tool", { tool, version: version ?? null }),
  removeTool: (tool: string) => invoke<void>("remove_tool", { tool }),
  /** Ghost text at the cursor; null when the file must not be sent, nothing fits, or it was cancelled. */
  inlineComplete: (request: InlineRequest) => invoke<InlineSuggestion | null>("inline_complete", { request }),
  inlineCancel: (requestId: string) => invoke<void>("inline_cancel", { requestId }),
  /** Looked up at most once a day unless `force`. */
  toolUpdates: (force: boolean) => invoke<ToolUpdate[]>("tool_updates", { force }),
  runTargets: (projectRoot: string, profile: string, directory: string) => invoke<RunTarget[]>("run_targets", { projectRoot, profile, directory }),
  changedFiles: (projectRoot: string, tabId: string) => invoke<ChangedFile[]>("changed_files", { projectRoot, tabId }),
  /** The project's git branch; null outside a git repository. */
  gitBranch: (projectRoot: string) => invoke<string | null>("git_branch", { projectRoot }),
  /** Whether agents can work in the project: they need git and a repository with a commit. */
  gitState: (projectRoot: string) => invoke<GitState>("git_state", { projectRoot }),
  /** git init (when needed), a .gitignore and a first commit; returns how many files it has. */
  gitSetUp: (projectRoot: string, ignoreDirs: string[]) => invoke<number>("git_set_up", { projectRoot, ignoreDirs }),
  gitBranches: (projectRoot: string) => invoke<GitBranch[]>("git_branches", { projectRoot }),
  /** Returns the branch the project is on afterwards. */
  gitSwitchBranch: (projectRoot: string, name: string, create: boolean) => invoke<string>("git_switch_branch", { projectRoot, name, create }),
  /** The user's shell in a pseudo-terminal in `cwd`; output arrives as "terminal-output" events. */
  terminalOpen: (cwd: string, cols: number, rows: number) => invoke<number>("terminal_open", { cwd, cols, rows }),
  terminalWrite: (id: number, data: string) => invoke<void>("terminal_write", { id, data }),
  terminalResize: (id: number, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: number) => invoke<void>("terminal_close", { id }),
  acceptAgent: (projectRoot: string, tabId: string, agent: string, title: string, force: boolean) =>
    invoke<ApplyResult>("accept_agent", { projectRoot, tabId, agent, title, force }),
  discardAgent: (projectRoot: string, tabId: string) => invoke<void>("discard_agent", { projectRoot, tabId }),
  pullPlan: (projectRoot: string, tabId: string) => invoke<PullPlan>("pull_plan", { projectRoot, tabId }),
  pullMerge: (projectRoot: string, tabId: string, agent: string, title: string, push: boolean) => invoke<PullMerged>("pull_merge", { projectRoot, tabId, agent, title, push }),
  pullGithub: (projectRoot: string, tabId: string, agent: string, title: string, body: string) => invoke<PullRecord>("pull_github", { projectRoot, tabId, agent, title, body }),
  pullHistory: (projectRoot: string) => invoke<PullRecord[]>("pull_history", { projectRoot }),
  openGithubPage: (url: string) => invoke<void>("open_github_page", { url }),
  /** Opens the folder with AGENTCode.log; returns its path. */
  openLogFolder: () => invoke<string>("open_log_folder"),
  backlogStatus: (projectRoot: string) => invoke<BacklogStatus>("backlog_status", { projectRoot }),
  backlogInit: (projectRoot: string, name: string) => invoke<void>("backlog_init", { projectRoot, name }),
  backlogTasks: (projectRoot: string) => invoke<BacklogTask[]>("backlog_tasks", { projectRoot }),
  backlogTask: (projectRoot: string, id: string) => invoke<BacklogTask>("backlog_task", { projectRoot, id }),
  /** Returns the new task's id. */
  backlogCreate: (projectRoot: string, title: string, description: string, criteria: string[], priority: string | null) => invoke<string>("backlog_create", { projectRoot, title, description, criteria, priority }),
  backlogUpdate: (projectRoot: string, id: string, status: string, change: { assignee?: string; notes?: string; summary?: string } = {}) =>
    invoke<void>("backlog_update", { projectRoot, id, status, assignee: change.assignee ?? null, notes: change.notes ?? null, summary: change.summary ?? null }),
  reviewStart: (request: ReviewRequest) => invoke<void>("review_start", { request }),
  reviewStop: (tabId: string) => invoke<boolean>("review_stop", { tabId }),
  reviewsLoad: (projectRoot: string) => invoke<{ reviews: Review[]; running: string[] }>("reviews_load", { projectRoot }),
  reviewNote: (projectRoot: string, tabId: string, note: number, status: ReviewNote["status"], answer: string | null) => invoke<void>("review_note", { projectRoot, tabId, note, status, answer }),
  readFile: (projectRoot: string, path: string) => invoke<OpenedFile>("read_project_file", { projectRoot, path }),
  writeFile: (projectRoot: string, path: string, content: string, expectedModifiedMs: number | null) =>
    invoke<number>("write_project_file", { projectRoot, path, content, expectedModifiedMs }),
  lspOpen: (projectRoot: string, path: string, language: string) => invoke<LspOpenOutcome>("lsp_open", { projectRoot, path, language }),
  lspRequest: (server: string, method: string, params: unknown) => invoke<any>("lsp_request", { server, method, params }),
  lspNotify: (server: string, method: string, params: unknown) => invoke<void>("lsp_notify", { server, method, params }),
  lspStop: (server: string) => invoke<void>("lsp_stop", { server }),
  lspStopAll: () => invoke<void>("lsp_stop_all"),
  lspRefreshCompileCommands: (projectRoot: string) => invoke<void>("lsp_refresh_compile_commands", { projectRoot }),
  lspAllow: (projectRoot: string, tool: string) => invoke<void>("lsp_allow", { projectRoot, tool }),
  readExternalFile: (path: string) => invoke<string>("read_external_file", { path }),
  resetAgentChanges: (projectRoot: string, tabId: string) => invoke<void>("reset_agent_changes", { projectRoot, tabId }),
  /** Puts back what an agent changed outside its files and folders; returns those files. */
  undoOutsideScope: (projectRoot: string, tabId: string, scope: string[]) => invoke<string[]>("undo_outside_scope", { projectRoot, tabId, scope }),
  agentsLoad: (projectRoot: string) => invoke<unknown[]>("agents_load", { projectRoot }),
  agentsSave: (projectRoot: string, agents: unknown[]) => invoke<void>("agents_save", { projectRoot, agents }),
  profileOpen: (id: string) => invoke<ProfileFile>("profile_open", { id }),
  profileSave: (id: string, content: string) => invoke<void>("profile_save", { id, content }),
  profileReset: (id: string) => invoke<void>("profile_reset", { id }),
  userSkillsLoad: () => invoke<UserSkills>("user_skills_load"),
  userSkillsSave: (skills: UserSkills) => invoke<void>("user_skills_save", { skills }),
  profilesList: () => invoke<{ profiles: ProfileSummary[]; errors: string[] }>("profiles_list"),
  chatgptStatus: () => invoke<ChatGPTStatus>("chatgpt_status"),
  chatgptSignIn: () => invoke<ChatGPTStatus>("chatgpt_sign_in"),
  chatgptSignOut: () => invoke<void>("chatgpt_sign_out"),
  chatgptModels: () => invoke<ChatGPTModel[]>("chatgpt_models"),
  /** The chat models an open-source model server (Ollama, LM Studio...) offers. */
  localModels: (server: string) => invoke<string[]>("local_models", { server }),
  /** OpenCode: whether it is installed and which services (OpenRouter, DeepSeek, Gemini, Mistral) have a key. */
  opencodeStatus: () => invoke<OpenCodeStatus>("opencode_status"),
  opencodeSetKey: (service: string, key: string) => invoke<void>("opencode_set_key", { service, key }),
  opencodeDeleteKey: (service: string) => invoke<void>("opencode_delete_key", { service }),
  /** The models of the services with a key, newest first, with prices per million tokens. */
  opencodeModels: () => invoke<OpenCodeModel[]>("opencode_models"),
  /** Ollama: a copy of the model with a context long enough for an agent; returns its name. */
  localLongerContext: (server: string, model: string) => invoke<{ model: string; context: number }>("local_longer_context", { server, model }),
};

export function errorText(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : JSON.stringify(error);
}
