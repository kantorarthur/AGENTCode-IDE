import { create } from "zustand";
import {
  api,
  errorText,
  type AgentEvent,
  type ChangedFile,
  type ChatGPTStatus,
  type Detection,
  type Forecast,
  type GitState,
  type LintResult,
  type OpenCodeStatus,
  type PlanEntry,
  type ProjectScan,
  type PullMerged,
  type PullRecord,
  type RunResult,
  type SkillInfo,
  type StepResult,
  type TokenCount,
  type ToolStatus,
  type TrustRequest,
  type UserSkills,
  type VerifyPlanEvent,
  type VerifyProgressEvent,
} from "./lib/api";
import { applyTheme, resolveTheme, type Theme, type ThemePreference } from "./lib/theme";
import { askFirst, mayLoseUnsaved } from "./lib/confirm";
import { restartLanguageServers } from "./lib/lsp";
import { forgetProject, rememberProject } from "./lib/project";
import { useSpend } from "./lib/spend";
import * as groups from "./lib/editorGroups";
import { applyHelper, endHelpers, type Helper, type HelperUpdate } from "./lib/helpers";
import { foldersOf, normalizeScope, sameScope, scopeChangeMessage, scopeInstructions, scopeLabel } from "./lib/scope";
import { agentKey, fileKey, parseKey, visibleKeys, type DropZone, type Layout, type PaneKey } from "./lib/editorGroups";
import { ANTHROPIC_DRY_RUN_MODEL, ANTHROPIC_MODELS, ANTHROPIC_PROVIDER, CHATGPT_PROVIDER, LOCAL_PROVIDER, OPENCODE_PROVIDER, OPENCODE_SERVICES, type ModelOption } from "./lib/models";

/** The tabs of the Settings dialog. */
export type SettingsTab = "agents" | "skills" | "appearance" | "shortcuts" | "toolchain" | "languages" | "about";

export type TabStatus = "idle" | "starting" | "running" | "verifying" | "done" | "failed" | "stopped";

/** One message of an agent's chat. */
export interface ChatMessage {
  /** "note": a line from the IDE in the chat, such as which skills were turned on. */
  role: "user" | "agent" | "note";
  text: string;
  at: number;
  /** Agent replies: what this reply cost (null on the ChatGPT plan). */
  costUsd?: number | null;
  failed?: boolean;
  /** A message the IDE wrote for the user from a review's note (not the agent's task). */
  fromReview?: boolean;
}

/** A deployed agent: its own worktree, model, skills and one conversation. */
export interface AgentTab {
  id: string;
  name: string;
  provider: string;
  /** Skill ids; their text is added to this agent's system prompt only. */
  skills: string[];
  /** Claude: the conversation id, chosen at deploy time and kept across messages. */
  sessionId: string;
  /** Claude: what the CLI last said the whole conversation had cost. A message costs what it adds. */
  sessionCostUsd: number | null;
  /** Codex: the thread, reported after the first message. */
  threadId: string | null;
  /** True after the first message: the next one continues the conversation. */
  started: boolean;
  /** The skills the conversation already knows about; a change is told to the agent with the next message. */
  skillsSent: string[];
  /** The files and folders it may change (project paths); empty is the whole project. */
  scope: string[];
  /** The scope the conversation already knows about, like skillsSent. */
  scopeSent: string[];
  /** Skills taken off this agent's list; other agents still see them. */
  hiddenSkills: string[];
  /** Files it changed outside its scope that were put back, told to it with the next message. */
  undoneOutside: string[];
  /** When it was deployed (ms); null for agents saved before this was kept. */
  createdAt: number | null;
  /** Everything it used in all its answers (inputTokens/outputTokens are the last answer's). */
  totalInputTokens: number;
  totalOutputTokens: number;
  /** Answers it finished, failed ones included. */
  runs: number;
  messages: ChatMessage[];
  model: string;
  prompt: string;
  status: TabStatus;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  resultText: string;
  activity: string[];
  /** The sub-agents it started for its last message. */
  helpers: Helper[];
  /** The steps verification will run, from the "verify-plan" event; results fill in by key. */
  verifyPlan: PlanEntry[];
  verification: StepResult[];
  verifyWarnings: string[];
  /** Set when the project config has commands the user must trust before they run. */
  trustRequest: TrustRequest | null;
  changes: ChangedFile[];
  /** When its last changes were accepted, merged or thrown away: its pull request is what it was
   *  asked after that (ms since 1970; 0 for all of the chat). */
  pullSince: number;
  /** The Backlog.md task this agent was given ("TASK-7"), until its pull request is merged. */
  taskId: string | null;
  selectedFile: string | null;
  error: string | null;
}

/** A file outside the project that go to definition opened (a system header), read-only. */
export interface ExternalSource {
  /** The URI the language server knows it by. */
  uri: string;
  /** The URI of its Monaco model. */
  modelUri: string;
  server: string;
  language: string;
}

/** A project file open in the editor. savedContent is what is on disk, content what the user typed. */
export interface OpenFile {
  path: string;
  content: string;
  savedContent: string;
  modifiedMs: number;
  conflict: boolean;
  readOnly: boolean;
  note: string | null;
  external?: ExternalSource;
  /** A language profile from Settings (app data, not the project). */
  profile?: { id: string; custom: boolean };
}

/** Where an open language profile is listed among the open files (and its editor model). */
export function profilePath(id: string): string {
  return `agentic-profiles/${id}.json`;
}

function profileNote(custom: boolean): string {
  return custom ? "Language profile · your copy, used instead of the built-in one" : "Language profile · built-in; saving makes your own copy";
}

export interface DryRun {
  tabId: string | null;
  status: "idle" | "running" | "done" | "failed";
  text: string;
}

interface Settings {
  cliPath: string;
  codexPath: string;
  /** The open-source model server (Ollama, LM Studio...), empty when none is set. */
  localServer: string;
  theme: ThemePreference;
  /** Build and test an agent's changes as soon as it answers. */
  verifyOnFinish: boolean;
}

interface State {
  projectRoot: string | null;
  scan: ProjectScan | null;
  detection: Detection | null;
  scanning: boolean;
  /** Whether agents can work in the project (null while it opens). */
  gitState: GitState | null;
  /** Makes the project ready for agents, after asking: git init, a .gitignore, a first commit. */
  setUpGit: () => Promise<void>;
  profilesDir: string;
  toolchain: ToolStatus[] | null;
  toolchainLoading: boolean;
  backend: string;
  apiKeySet: boolean;
  chatgpt: ChatGPTStatus;
  chatgptModels: ModelOption[];
  chatgptBusy: boolean;
  /** The open-source models the server in Settings offers. */
  localModels: ModelOption[];
  localBusy: boolean;
  /** Why the open-source model server could not be reached, if it could not. */
  localError: string | null;
  /** OpenCode: installed or not, and which services have a key; null until loaded. */
  opencode: OpenCodeStatus | null;
  opencodeModels: ModelOption[];
  opencodeBusy: boolean;
  opencodeError: string | null;
  settingsOpen: boolean;
  /** The tab Settings shows; kept while the dialog is closed, so it opens where you left it. */
  settingsTab: SettingsTab;
  settings: Settings;
  theme: Theme;
  notice: string | null;
  /** An error: shown in the middle of the screen, above everything, for 10 seconds. */
  alert: string | null;

  prompt: string;
  lint: LintResult | null;
  tokenCount: TokenCount | null;
  forecasts: Record<string, Forecast>;

  tabs: AgentTab[];
  /** The selected agent: its skills on the right, its changes marked in the tree. */
  activeTabId: string | null;
  openFiles: OpenFile[];
  /** The file in the focused group, or else the last one shown. */
  activeFilePath: string | null;
  /** The editor area: side-by-side groups of file and agent tabs. */
  layout: Layout;
  /** Messages being written to agents other than the selected one; the selected one's is `prompt`. */
  drafts: Record<string, string>;
  dryRun: DryRun;

  /** Built-in skills (with the user's edits) followed by the user's own. */
  skillCatalog: SkillInfo[];
  builtinSkills: SkillInfo[];
  userSkills: UserSkills;
  /** Adds a skill (no id) or saves changes to one. */
  saveSkill: (skill: { id?: string; name: string; summary: string; content: string }) => Promise<void>;
  /** Built-in: back to the shipped text. The user's own: deleted. */
  resetOrDeleteSkill: (id: string) => Promise<void>;
  /** Deletes a skill everywhere: a built-in one is hidden until restored, the user's own is gone.
   *  Agents that had it turned on lose it. */
  deleteSkill: (id: string) => Promise<void>;
  /** Shows a deleted built-in skill again. */
  restoreSkill: (id: string) => Promise<void>;

  initialize: () => Promise<void>;
  openProject: (root: string) => Promise<void>;
  setPrompt: (prompt: string) => void;
  appendToPrompt: (text: string) => void;
  refreshLint: () => Promise<void>;
  refreshForecast: () => Promise<void>;
  deployAgent: (name: string, model: string, skills: string[], scope?: string[]) => Promise<string | null>;
  /** Sends the agent's draft (the prompt box for the selected agent), or `text` when given:
   *  then the draft is left as it is. */
  sendMessage: (tabId: string, text?: string, fromReview?: boolean) => Promise<void>;
  setAgentSkills: (tabId: string, skills: string[]) => void;
  /** The files and folders an agent may change; empty is the whole project. */
  setAgentScope: (tabId: string, scope: string[]) => void;
  /** Takes a skill off one agent's list (and turns it off for it); the others keep it. */
  hideSkillForAgent: (tabId: string, skillId: string) => void;
  /** Puts skills taken off an agent's list back on it (all of them when no id is given). */
  showSkillsForAgent: (tabId: string, skillId?: string) => void;
  newChat: (tabId: string) => void;
  /** True when they were thrown away. */
  resetChanges: (tabId: string) => Promise<boolean>;
  removeAgent: (tabId: string) => Promise<void>;
  runDryRun: () => Promise<void>;
  stopAgent: (tabId: string) => Promise<void>;
  /** Selects an agent and shows its chat; selecting the agent whose chat is shown closes it. */
  selectTab: (tabId: string | null) => void;
  /** Closes an agent's chat tab without removing the agent. Selecting the agent opens it again. */
  closeAgentTab: (tabId: string) => void;
  /** Shows a file or agent tab (in a given group, or where it fits). */
  showPane: (key: PaneKey, groupId?: string) => void;
  /** A dragged tab dropped beside a group or into it. */
  dropPane: (key: PaneKey, groupId: string, zone: DropZone) => void;
  focusGroup: (groupId: string) => void;
  resizeGroups: (index: number, share: number) => void;
  openFile: (path: string) => Promise<void>;
  openExternalFile: (path: string, external: ExternalSource) => Promise<void>;
  openProfile: (id: string) => Promise<void>;
  resetProfile: (id: string) => Promise<void>;
  /** Asks first when the file has unsaved changes. */
  closeFile: (path: string) => Promise<void>;
  /** Switches the project to another branch (or a new one); throws git's reason. Open files
   *  follow: reloaded from the new branch, closed when it does not have them. */
  switchBranch: (name: string, create: boolean) => Promise<string>;
  /** Grows when the project's branch changes, so the title bar reads it again. */
  branchVersion: number;
  editFile: (path: string, content: string) => void;
  saveFile: (path: string, force?: boolean) => Promise<void>;
  reloadFile: (path: string) => Promise<void>;
  selectFile: (tabId: string, path: string) => void;
  verifyTab: (tabId: string, ignoreProjectConfig?: boolean) => Promise<void>;
  trustAndVerify: (tabId: string) => Promise<void>;
  cancelVerification: (tabId: string) => Promise<void>;
  handleVerifyPlan: (event: VerifyPlanEvent) => void;
  handleVerifyProgress: (event: VerifyProgressEvent) => void;
  loadToolchain: () => Promise<void>;
  /** Decisions about changes go through lib/pulls.ts, which also tells the task and the history. */
  acceptTab: (tabId: string, title: string, force: boolean) => Promise<string[]>;
  discardTab: (tabId: string) => Promise<void>;
  /** Links an agent to the Backlog.md task it was given. */
  setAgentTask: (tabId: string, taskId: string | null) => void;
  /** Merges an agent's pull request into the project's branch (and pushes it); throws git's reason. */
  mergePull: (tabId: string, title: string, push: boolean) => Promise<PullMerged>;
  /** Pushes the agent's branch and opens a pull request on GitHub. */
  openPullOnGithub: (tabId: string, title: string, body: string) => Promise<PullRecord>;
  handleAgentEvent: (event: AgentEvent) => void;
  /** Opens Settings, on `tab` when given. */
  setSettingsOpen: (open: boolean, tab?: SettingsTab) => void;
  saveApiKey: (key: string) => Promise<void>;
  removeApiKey: () => Promise<void>;
  signInChatGPT: () => Promise<void>;
  signOutChatGPT: () => Promise<void>;
  /** Saves the open-source model server and lists its models; an empty address forgets it. */
  connectLocalServer: (server: string) => Promise<void>;
  /** An open-source agent whose model's context is too short: moves it to a copy of the model
   *  with a longer one (Ollama) and sends its last message again. */
  lengthenAgentContext: (tabId: string) => Promise<void>;
  /** Reads whether OpenCode is installed and its services' keys, then lists their models. */
  loadOpenCode: () => Promise<void>;
  installOpenCode: () => Promise<void>;
  setOpenCodeKey: (service: string, key: string) => Promise<void>;
  removeOpenCodeKey: (service: string) => Promise<void>;
  setCliPath: (path: string) => void;
  setCodexPath: (path: string) => void;
  setVerifyOnFinish: (on: boolean) => void;
  setThemePreference: (preference: ThemePreference) => void;
  setSystemTheme: (theme: Theme) => void;
  setNotice: (notice: string | null) => void;
  setAlert: (alert: string | null) => void;
}

const SETTINGS_KEY = "agentic-ide.settings";

function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<Settings>;
    const theme = stored.theme === "light" || stored.theme === "dark" ? stored.theme : "system";
    return { cliPath: stored.cliPath ?? "", codexPath: stored.codexPath ?? "", localServer: stored.localServer ?? "", theme, verifyOnFinish: stored.verifyOnFinish !== false };
  } catch {
    return { cliPath: "", codexPath: "", localServer: "", theme: "system", verifyOnFinish: true };
  }
}

interface SavedAgent {
  id: string;
  name: string;
  provider: string;
  model: string;
  skills: string[];
  sessionId: string;
  sessionCostUsd?: number | null;
  threadId: string | null;
  started: boolean;
  skillsSent?: string[];
  scope?: string[];
  scopeSent?: string[];
  hiddenSkills?: string[];
  undoneOutside?: string[];
  createdAt?: number | null;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  runs?: number;
  messages: ChatMessage[];
  costUsd: number | null;
  pullSince?: number;
  taskId?: string | null;
}

function newTab(agent: SavedAgent): AgentTab {
  return {
    ...agent,
    // Before this was kept, a reply's cost was the total as the CLI gave it.
    sessionCostUsd: agent.sessionCostUsd !== undefined ? agent.sessionCostUsd : ([...agent.messages].reverse().find((message) => message.role === "agent" && message.costUsd != null)?.costUsd ?? null),
    pullSince: agent.pullSince ?? 0,
    taskId: agent.taskId ?? null,
    skillsSent: agent.skillsSent ?? (agent.started ? agent.skills : []),
    scope: agent.scope ?? [],
    scopeSent: agent.scopeSent ?? (agent.started ? (agent.scope ?? []) : []),
    hiddenSkills: agent.hiddenSkills ?? [],
    undoneOutside: agent.undoneOutside ?? [],
    createdAt: agent.createdAt ?? agent.messages[0]?.at ?? null,
    totalInputTokens: agent.totalInputTokens ?? 0,
    totalOutputTokens: agent.totalOutputTokens ?? 0,
    runs: agent.runs ?? 0,
    prompt: "",
    status: "idle",
    inputTokens: 0,
    outputTokens: 0,
    turns: 0,
    resultText: "",
    activity: [],
    helpers: [],
    verifyPlan: [],
    verification: [],
    verifyWarnings: [],
    trustRequest: null,
    changes: [],
    selectedFile: null,
    error: null,
  };
}

// Tab ids become folder and branch names: letters, digits, '-' and '_' only.
function agentId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "agent";
  return `${slug}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function newSessionId(): string {
  return crypto.randomUUID();
}

function savedAgent(tab: AgentTab): SavedAgent {
  const { id, name, provider, model, skills, sessionId, sessionCostUsd, threadId, started, skillsSent, scope, scopeSent, hiddenSkills, undoneOutside, createdAt, totalInputTokens, totalOutputTokens, runs, messages, costUsd, pullSince, taskId } = tab;
  return { id, name, provider, model, skills, sessionId, sessionCostUsd, threadId, started, skillsSent, scope, scopeSent, hiddenSkills, undoneOutside, createdAt, totalInputTokens, totalOutputTokens, runs, messages, costUsd, pullSince, taskId };
}

/** Skills turned on or off during a conversation: the agent is told with the next message, since
 * its instructions stay as they were when the conversation started. */
function skillChangeMessage(before: string[], after: string[], catalog: SkillInfo[], builtins: SkillInfo[]): string {
  const name = (id: string) => catalog.find((skill) => skill.id === id)?.name ?? builtins.find((skill) => skill.id === id)?.name ?? id;
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  const parts: string[] = [];
  if (added.length > 0) {
    parts.push(`The user turned on these skills for you. Follow them from now on:\n\n${skillInstructions(added, catalog)}`);
  }
  if (removed.length > 0) {
    parts.push(`The user turned off these skills. Stop following them: ${removed.map(name).join(", ")}.`);
  }
  return parts.join("\n\n");
}

/** The built-in skills with the user's edits, then the user's own skills. Built-in skills the
 *  user deleted are left out. */
function mergeSkills(builtins: SkillInfo[], user: UserSkills): SkillInfo[] {
  const hidden = user.hidden ?? [];
  const edited = builtins.filter((skill) => !hidden.includes(skill.id)).map((skill) => {
    const override = user.overrides[skill.id];
    return override ? { ...skill, ...override } : skill;
  });
  return [...edited, ...user.custom.map((skill) => ({ ...skill, memory_line: skill.memory_line ?? "", only_for: skill.only_for ?? [] }))];
}

/** What an agent's skills add to its system prompt. */
export function skillInstructions(skillIds: string[], catalog: SkillInfo[]): string {
  const texts = skillIds.map((id) => catalog.find((skill) => skill.id === id)?.content ?? "").filter((text) => text.trim() !== "");
  return texts.length === 0 ? "" : `# Skills for this agent\n\nFollow these rules in this project.\n\n${texts.join("\n\n---\n\n")}\n`;
}

/** What OpenCode sends with every request besides the prompt: its instructions and tools. */
const OPENCODE_OVERHEAD_TOKENS = 11_000;

type ModelLists = { chatgptModels: ModelOption[]; localModels: ModelOption[]; opencodeModels: ModelOption[] };

/** Every model the user can run right now, across providers; open-source models first, then
 *  OpenCode's (OpenRouter's open-source models lead them). */
export function allModels(state: ModelLists): ModelOption[] {
  return [...state.localModels, ...state.opencodeModels, ...ANTHROPIC_MODELS, ...state.chatgptModels];
}

export function modelLabel(state: ModelLists, id: string): string {
  return allModels(state).find((model) => model.id === id)?.label ?? id;
}

interface StreamMessage {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  /** What this run cost. */
  total_cost_usd?: number;
  /** What the whole conversation has cost, as the CLI counts it. */
  session_cost_usd?: number;
  num_turns?: number;
  usage?: Record<string, number>;
  message?: { content?: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown>; is_error?: boolean; content?: unknown }> };
}

// One short line per assistant step, shown while the agent works.
function describeMessage(message: StreamMessage): string | null {
  // A tool that failed comes back in a "user" message: a line starting with "failed", so the
  // chat can tell when the agent keeps failing.
  if (message.type === "user") {
    const failed = (message.message?.content ?? []).find((block) => block.type === "tool_result" && block.is_error);
    if (!failed) {
      return null;
    }
    const content = failed.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("\n") : "";
    const first = text.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
    return first ? `failed: ${first.slice(0, 140)}` : "failed";
  }
  if (message.type !== "assistant") {
    return null;
  }
  for (const block of message.message?.content ?? []) {
    if (block.type === "tool_use" && (block.name === "Agent" || block.name === "Task")) {
      return `helper: ${String(block.input?.description ?? "")}`.trim();
    }
    if (block.type === "tool_use") {
      const target = block.input?.file_path ?? block.input?.command ?? block.input?.pattern ?? "";
      return `${block.name ?? "tool"} ${String(target)}`.trim();
    }
    if (block.type === "text" && block.text) {
      return block.text.split("\n")[0]?.slice(0, 140) ?? null;
    }
  }
  return null;
}

let lintTimer: ReturnType<typeof setTimeout> | undefined;
let forecastTimer: ReturnType<typeof setTimeout> | undefined;

const initialSettings = loadSettings();

/** A skill limited to some languages fits only a project where one of them was detected. */
export function skillFitsProject(skill: SkillInfo, detection: Detection | null): boolean {
  return skill.only_for.length === 0 || (detection?.languages ?? []).some((language) => skill.only_for.includes(language.id));
}

export const useStore = create<State>((set, get) => {
  // The project whose agents.json was read into `tabs`. Null while a project opens: until then
  // `tabs` is not the project's list, and saving it would delete the agents in the file.
  let agentsRoot: string | null = null;
  // The agents of projects that were left while one of them was working, by project. Their
  // events still arrive and are kept here and in their own agents.json until the project is back.
  const leftWorking = new Map<string, AgentTab[]>();
  const leftRootOf = (tabId: string) => [...leftWorking.keys()].find((root) => leftWorking.get(root)?.some((tab) => tab.id === tabId)) ?? null;

  const findTab = (tabId: string) => [...get().tabs, ...[...leftWorking.values()].flat()].find((tab) => tab.id === tabId);
  /** The project an agent belongs to, which may not be the one on screen; null when it is gone. */
  const rootOf = (tabId: string) => leftRootOf(tabId) ?? (get().tabs.some((tab) => tab.id === tabId) ? get().projectRoot : null);

  const updateTab = (tabId: string, change: (tab: AgentTab) => Partial<AgentTab>) => {
    const changed = (tabs: AgentTab[]) => tabs.map((tab) => (tab.id === tabId ? { ...tab, ...change(tab) } : tab));
    const left = leftRootOf(tabId);
    if (left) {
      leftWorking.set(left, changed(leftWorking.get(left) ?? []));
    } else {
      set((state) => ({ tabs: changed(state.tabs) }));
    }
  };

  const knownFiles = () => get().scan?.files.map((file) => file.path) ?? [];

  /** Puts a new editor layout in place and keeps the active file and agent in step with it: the
   * focused group's tab becomes the active file or agent. When the selected agent changes, the
   * message being written goes to the old agent's draft and the new agent's draft comes back. */
  const commit = (layout: Layout, extra: Partial<State> = {}) => {
    const state = get();
    const focused = layout.groups.find((group) => group.id === layout.focused);
    const item = focused?.active ? parseKey(focused.active) : null;
    const shownFiles = visibleKeys(layout)
      .map(parseKey)
      .flatMap((shown) => (shown.kind === "file" ? [shown.path] : []));
    const activeFilePath =
      item?.kind === "file" ? item.path : state.activeFilePath && shownFiles.includes(state.activeFilePath) ? state.activeFilePath : (shownFiles[0] ?? null);
    const activeTabId = "activeTabId" in extra ? (extra.activeTabId ?? null) : item?.kind === "agent" ? item.id : state.activeTabId;
    const change: Partial<State> = { ...extra, layout, activeFilePath, activeTabId };
    const switched = activeTabId !== state.activeTabId;
    if (switched) {
      const drafts = state.activeTabId ? { ...state.drafts, ...extra.drafts, [state.activeTabId]: state.prompt } : { ...state.drafts, ...extra.drafts };
      change.drafts = drafts;
      change.prompt = activeTabId ? (drafts[activeTabId] ?? "") : "";
      change.lint = null;
      change.tokenCount = null;
      change.forecasts = {};
    }
    set(change);
    if (switched) {
      void get().refreshLint();
      void get().refreshForecast();
    }
  };

  // Without verification on finish, the changes are still listed for review.
  const refreshChanges = async (tabId: string) => {
    const root = rootOf(tabId);
    if (!root) {
      return;
    }
    try {
      const changes = await api.changedFiles(root, tabId);
      updateTab(tabId, (tab) => ({ changes, selectedFile: tab.selectedFile ?? changes[0]?.path ?? null }));
    } catch (error) {
      set({ alert: errorText(error) });
    }
  };

  // When a turn ends, files the agent changed outside its scope are put back and listed in its chat.
  const enforceScope = async (tabId: string) => {
    const root = rootOf(tabId);
    const tab = findTab(tabId);
    if (!root || !tab || tab.scope.length === 0) {
      return;
    }
    try {
      const undone = await api.undoOutsideScope(root, tabId, tab.scope);
      if (undone.length > 0) {
        updateTab(tabId, (current) => ({
          undoneOutside: [...new Set([...current.undoneOutside, ...undone])],
          messages: [...current.messages, { role: "note", text: `Undid changes outside ${current.name}'s files: ${undone.join(", ")}`, at: Date.now() }],
        }));
        saveAgents(tabId);
      }
    } catch (error) {
      set({ alert: errorText(error) });
    }
  };

  // Agents and their chats are kept in .agentic_ide/agents.json; writes are batched.
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const writeAgents = (root: string) => {
    clearTimeout(saveTimers.get(root));
    saveTimers.delete(root);
    const tabs = root === agentsRoot ? get().tabs : leftWorking.get(root);
    if (tabs) {
      api.agentsSave(root, tabs.map(savedAgent)).catch((error: unknown) => set({ alert: errorText(error) }));
    }
  };
  /** Saves the open project's agents, or those of the project `tabId` belongs to. */
  const saveAgents = (tabId?: string) => {
    const root = (tabId && leftRootOf(tabId)) || agentsRoot;
    if (root) {
      clearTimeout(saveTimers.get(root));
      saveTimers.set(root, setTimeout(() => writeAgents(root), 300));
    }
  };

  /** Before another project opens: what is not saved yet is, and agents still working are kept. */
  const leaveAgents = () => {
    const root = agentsRoot;
    if (!root) {
      return;
    }
    if (saveTimers.has(root)) {
      writeAgents(root);
    }
    const { tabs } = get();
    if (tabs.some((tab) => tab.status === "starting" || tab.status === "running" || tab.status === "verifying")) {
      leftWorking.set(root, tabs);
    }
    agentsRoot = null;
  };

  const loadAgents = async (root: string) => {
    try {
      const saved = (await api.agentsLoad(root)) as SavedAgent[];
      if (get().projectRoot !== root) {
        return;
      }
      // Agents that kept working are further along than the file.
      const tabs =
        leftWorking.get(root) ??
        saved.filter((agent) => agent && typeof agent.id === "string").map((agent) => newTab({ ...agent, messages: agent.messages ?? [], skills: agent.skills ?? [] }));
      leftWorking.delete(root);
      // One deployed while the project was still opening is added to the list, not replaced by it.
      const deployed = get().tabs;
      agentsRoot = root;
      set({ tabs: [...tabs, ...deployed] });
      if (deployed.length > 0) {
        saveAgents();
      } else if (tabs[0]) {
        commit(groups.show(get().layout, agentKey(tabs[0].id)), { activeTabId: tabs[0].id });
      }
      // Changes an agent made before the app closed are still in its worktree. One that is working
      // now is left alone: its changes are read when its turn ends.
      for (const tab of tabs.filter((candidate) => candidate.status !== "starting" && candidate.status !== "running")) {
        api
          .changedFiles(root, tab.id)
          .then((changes) => updateTab(tab.id, () => ({ changes, selectedFile: changes[0]?.path ?? null })))
          .catch(() => undefined);
      }
    } catch (error) {
      // The file stays as it is, so the chats in it can still be recovered.
      set({ alert: `${errorText(error)}\nAgents are not saved until that file is repaired or deleted and the project is opened again.` });
    }
  };

  // A saved or reset profile changes detection, the Build/Run commands, the toolchain and the
  // language servers: everything is read again.
  const profilesChanged = async (message: string) => {
    const root = get().projectRoot;
    set({ toolchain: null });
    if (root) {
      await get().openProject(root);
    }
    await restartLanguageServers();
    set({ notice: message });
  };

  const agentReply = (tabId: string, text: string, costUsd: number | null, failed: boolean) => {
    if (costUsd !== null) {
      useSpend.getState().add(costUsd);
    }
    updateTab(tabId, (tab) => ({
      messages: [...tab.messages, { role: "agent", text: text || (failed ? "The agent stopped without an answer." : "Done."), at: Date.now(), costUsd, failed }],
      costUsd: costUsd === null ? tab.costUsd : (tab.costUsd ?? 0) + costUsd,
    }));
    saveAgents(tabId);
  };

  const loadChatGPTModels = async () => {
    try {
      const models = await api.chatgptModels();
      set({ chatgptModels: models.map((model) => ({ id: model.slug, label: model.displayName, provider: CHATGPT_PROVIDER })) });
    } catch (error) {
      set({ alert: errorText(error) });
    }
  };
  /** Lists the server's models; quiet when `quiet` (at start-up the server may simply be off). */
  const loadLocalModels = async (server: string, quiet: boolean) => {
    set({ localBusy: true });
    try {
      const names = await api.localModels(server);
      set({ localModels: names.map((name) => ({ id: name, label: name, provider: LOCAL_PROVIDER })), localError: null });
      if (names.length === 0 && !quiet) {
        set({ localError: "The server has no chat models yet. Download one first, for example: ollama pull qwen3-coder" });
      }
    } catch (error) {
      set({ localModels: [], localError: errorText(error) });
    } finally {
      set({ localBusy: false });
    }
  };
  // The C++ skills (the only skills for now) use the C++ standard of the project.
  const languageVersions = () => get().detection?.languages.map((language) => language.version).filter((version) => version !== "") ?? [];
  const sourceExtensions = () => get().scan?.extensions ?? [];

  return {
    projectRoot: null,
    scan: null,
    detection: null,
    gitState: null,
    scanning: false,
    profilesDir: "",
    toolchain: null,
    toolchainLoading: false,
    backend: "",
    apiKeySet: false,
    chatgpt: { connected: false, email: null, planUsage: false },
    chatgptModels: [],
    chatgptBusy: false,
    localModels: [],
    localBusy: false,
    localError: null,
    opencode: null,
    opencodeModels: [],
    opencodeBusy: false,
    opencodeError: null,
    settingsOpen: false,
    settingsTab: "agents",
    settings: initialSettings,
    theme: resolveTheme(initialSettings.theme),
    notice: null,
    alert: null,

    prompt: "",
    lint: null,
    tokenCount: null,
    forecasts: {},

    tabs: [],
    activeTabId: null,
    layout: groups.emptyLayout(),
    drafts: {},
    openFiles: [],
    activeFilePath: null,
    dryRun: { tabId: null, status: "idle", text: "" },

    skillCatalog: [],
    builtinSkills: [],
    userSkills: { custom: [], overrides: {} },

    initialize: async () => {
      // Without a credential store (a Linux desktop with no keyring) there are no saved keys or
      // sign-ins; everything that needs none, local models too, works all the same.
      const withoutKeys = <T,>(none: T) => (error: unknown) => {
        set({ alert: `Your saved keys and sign-ins cannot be read: ${errorText(error)}` });
        return none;
      };
      try {
        const [info, catalog, keySet, chatgpt, profilesDir, userSkills] = await Promise.all([
          api.coreInfo(),
          api.skillsCatalog(),
          api.apiKeyStatus(ANTHROPIC_PROVIDER).catch(withoutKeys(false)),
          api.chatgptStatus().catch(withoutKeys<ChatGPTStatus>({ connected: false, email: null, planUsage: false })),
          api.profilesDirectory(),
          api.userSkillsLoad().catch(() => ({ custom: [], overrides: {} }) as UserSkills),
        ]);
        set({ backend: info.scan_backend, builtinSkills: catalog.skills, userSkills, skillCatalog: mergeSkills(catalog.skills, userSkills), apiKeySet: keySet, chatgpt, profilesDir });
        if (chatgpt.connected && chatgpt.planUsage) {
          await loadChatGPTModels();
        }
        if (get().settings.localServer) {
          await loadLocalModels(get().settings.localServer, true);
        }
        void get().loadOpenCode();
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    setUpGit: async () => {
      const { projectRoot, gitState, detection } = get();
      if (!projectRoot || gitState === "ready" || gitState === "missing") {
        return;
      }
      const folder = projectRoot.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? projectRoot;
      const question =
        (gitState === "none" ? `Set up git in ${folder}? AGENTCode runs git init, ` : `Make the first commit in ${folder}? AGENTCode `) +
        "adds a .gitignore if there is none (dependencies, build output, .env files and keys stay out) and commits the project's files as \"Initial commit\". Nothing is pushed anywhere.";
      if (!(await askFirst(question))) {
        return;
      }
      try {
        const files = await api.gitSetUp(projectRoot, detection?.scan.ignore_dirs ?? []);
        if (get().projectRoot !== projectRoot) {
          return;
        }
        set({ gitState: "ready", branchVersion: get().branchVersion + 1, notice: `Git is set up: the first commit has ${files} file${files === 1 ? "" : "s"}. Agents can work now.` });
      } catch (error) {
        set({ alert: errorText(error) });
        void api.gitState(projectRoot).then((state) => get().projectRoot === projectRoot && set({ gitState: state })).catch(() => undefined);
      }
    },

    openProject: async (root) => {
      const reopening = get().projectRoot === root;
      if (!reopening) {
        if (!(await mayLoseUnsaved(get().openFiles, "Open the other project and lose them?"))) {
          return;
        }
        leaveAgents();
      }
      // One update: nothing may see the new project with the old project's files still open.
      set({
        projectRoot: root,
        scanning: true,
        scan: null,
        toolchain: null,
        gitState: null,
        ...(reopening ? {} : { tabs: [], activeTabId: null, openFiles: [], activeFilePath: null, layout: groups.emptyLayout(), drafts: {}, prompt: "", detection: null }),
      });
      try {
        const [scan, detection] = await Promise.all([api.scanProject(root, get().profilesDir), api.detectProject(root)]);
        if (get().projectRoot !== root) {
          return; // Another project was opened meanwhile.
        }
        set({ scan, detection });
        void api.gitState(root).then((gitState) => get().projectRoot === root && set({ gitState })).catch(() => undefined);
        if (!reopening) {
          rememberProject(root);
          await loadAgents(root);
        }
        const problems = [...detection.profile_errors, ...(detection.config.error ? [detection.config.error] : [])];
        if (problems.length > 0) {
          set({ notice: problems.join("\n") });
        }
        void get().refreshLint();
        void get().refreshForecast();
      } catch (error) {
        set({ alert: errorText(error) });
        if (!reopening && get().projectRoot === root) {
          // A folder that cannot be read (moved, deleted) leaves the start page up.
          forgetProject(root);
          set({ projectRoot: null });
        }
      } finally {
        if (get().projectRoot === root || get().projectRoot === null) {
          set({ scanning: false });
        }
      }
    },

    setPrompt: (prompt) => {
      set({ prompt });
      clearTimeout(lintTimer);
      clearTimeout(forecastTimer);
      lintTimer = setTimeout(() => void get().refreshLint(), 250);
      forecastTimer = setTimeout(() => void get().refreshForecast(), 900);
    },

    appendToPrompt: (text) => {
      const current = get().prompt.trimEnd();
      get().setPrompt(current ? `${current}\n${text}` : text);
    },

    refreshLint: async () => {
      const { prompt } = get();
      if (!prompt.trim()) {
        set({ lint: null });
        return;
      }
      try {
        set({ lint: await api.lintPrompt(prompt, languageVersions(), sourceExtensions(), knownFiles()) });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    refreshForecast: async () => {
      const { prompt, projectRoot, tabs, activeTabId } = get();
      const agent = tabs.find((tab) => tab.id === activeTabId);
      if (!prompt.trim() || !projectRoot || !agent) {
        set({ forecasts: {}, tokenCount: null });
        return;
      }
      try {
        // Billed per token: Claude models, and OpenCode's with the prices from its catalog. ChatGPT
        // runs use the plan; models on the user's own server are free.
        const claude = ANTHROPIC_MODELS.some((option) => option.id === agent.model);
        const opencode = agent.provider === OPENCODE_PROVIDER ? get().opencodeModels.find((option) => option.id === agent.model) : undefined;
        const tokenCount = await api.countPromptTokens(projectRoot, claude ? agent.model : ANTHROPIC_MODELS[0]!.id, prompt);
        const forecast = claude
          ? await api.forecast(projectRoot, agent.model, prompt, tokenCount.tokens)
          : opencode?.inputCost !== undefined && opencode.outputCost !== undefined
            ? await api.forecast(projectRoot, agent.model, prompt, tokenCount.tokens, {
                // OpenCode's instructions and tools, measured on the wire; caching varies by provider,
                // so none is assumed (the estimate errs high until there are past runs).
                overhead_tokens: OPENCODE_OVERHEAD_TOKENS,
                prompt_cache: false,
                pricing: { input_per_million: opencode.inputCost, output_per_million: opencode.outputCost },
              })
            : null;
        set({ tokenCount, forecasts: forecast ? { [forecast.model]: forecast } : {} });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    deployAgent: async (name, model, skills, scope = []) => {
      const { projectRoot, apiKeySet, chatgpt } = get();
      const option = allModels(get()).find((candidate) => candidate.id === model);
      if (!projectRoot || !option || !name.trim()) {
        return null;
      }
      if (option.provider === ANTHROPIC_PROVIDER && !apiKeySet) {
        set({ settingsOpen: true, settingsTab: "agents", alert: "Add your Anthropic API key in Settings to deploy Claude agents." });
        return null;
      }
      if (option.provider === CHATGPT_PROVIDER && !chatgpt.planUsage) {
        set({ settingsOpen: true, settingsTab: "agents", alert: "Sign in with ChatGPT in Settings to deploy ChatGPT agents." });
        return null;
      }
      if (option.provider === LOCAL_PROVIDER && !get().settings.localServer) {
        set({ settingsOpen: true, settingsTab: "agents", alert: "Connect an open-source model server in Settings to deploy open-source agents." });
        return null;
      }
      if (option.provider === OPENCODE_PROVIDER && !get().opencode?.path) {
        set({ settingsOpen: true, settingsTab: "agents", alert: "Install OpenCode in Settings to deploy this agent." });
        return null;
      }
      const tab = newTab({
        id: agentId(name),
        name: name.trim(),
        provider: option.provider,
        model,
        skills,
        scope: normalizeScope(scope),
        createdAt: Date.now(),
        sessionId: newSessionId(),
        threadId: null,
        started: false,
        messages: [],
        costUsd: null,
      });
      set((state) => ({ tabs: [...state.tabs, tab] }));
      commit(groups.show(get().layout, agentKey(tab.id)), { activeTabId: tab.id });
      saveAgents();
      void get().refreshForecast();
      return tab.id;
    },

    sendMessage: async (tabId, given, fromReview) => {
      const { projectRoot, tokenCount, settings, skillCatalog, builtinSkills } = get();
      // The selected agent's message is `prompt`; another agent's is its draft.
      const selected = tabId === get().activeTabId;
      const prompt = given ?? (selected ? get().prompt : (get().drafts[tabId] ?? ""));
      const tab = get().tabs.find((candidate) => candidate.id === tabId);
      const text = prompt.trim();
      if (!projectRoot || !tab || !text || ["starting", "running", "verifying"].includes(tab.status)) {
        return;
      }
      // Skills or files changed since the conversation last heard of them, or files of its were put
      // back: say so before the message.
      const folders = foldersOf(knownFiles());
      const skillChange = tab.started ? skillChangeMessage(tab.skillsSent, tab.skills, skillCatalog, builtinSkills) : "";
      const scopeChanged = tab.started && !sameScope(tab.scopeSent, tab.scope);
      const undone =
        tab.undoneOutside.length > 0
          ? `The IDE undid your changes to these files because they are outside the files and folders you work on: ${tab.undoneOutside.join(", ")}.`
          : "";
      const preamble = [skillChange, scopeChanged ? scopeChangeMessage(tab.scope, folders) : "", undone].filter(Boolean).join("\n\n");
      const name = (id: string) => skillCatalog.find((skill) => skill.id === id)?.name ?? builtinSkills.find((skill) => skill.id === id)?.name ?? id;
      const on = tab.skills.filter((id) => !tab.skillsSent.includes(id)).map(name);
      const off = tab.skillsSent.filter((id) => !tab.skills.includes(id)).map(name);
      const note = [
        skillChange && on.length > 0 ? `Skills on: ${on.join(", ")}` : "",
        skillChange && off.length > 0 ? `Skills off: ${off.join(", ")}` : "",
        scopeChanged ? `Works on: ${scopeLabel(tab.scope, folders)}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      updateTab(tabId, (current) => ({
        status: "starting",
        prompt: text,
        error: null,
        activity: [],
        helpers: [],
        skillsSent: current.skills,
        scopeSent: current.scope,
        undoneOutside: [],
        messages: [...current.messages, ...(note ? [{ role: "note" as const, text: note, at: Date.now() }] : []), { role: "user", text, at: Date.now(), ...(fromReview ? { fromReview: true } : {}) }],
      }));
      // A message from elsewhere (a review's note) leaves the draft as it is.
      if (given === undefined && selected) {
        set({ prompt: "", lint: null, forecasts: {}, tokenCount: null });
      } else if (given === undefined) {
        set((state) => ({ drafts: { ...state.drafts, [tabId]: "" } }));
      }
      saveAgents();
      try {
        await api.startAgent({
          tabId,
          provider: tab.provider,
          model: tab.model,
          prompt: preamble ? `${preamble}\n\n---\n\n${text}` : text,
          projectRoot,
          planOnly: false,
          promptTokens: given !== undefined ? 0 : (tokenCount?.tokens ?? 0),
          cliPath: settings.cliPath || null,
          codexPath: settings.codexPath || null,
          sessionId: tab.provider === ANTHROPIC_PROVIDER ? tab.sessionId : null,
          resume: tab.started,
          sessionCostUsd: tab.provider === ANTHROPIC_PROVIDER ? tab.sessionCostUsd : null,
          threadId: tab.threadId,
          instructions: [skillInstructions(tab.skills, skillCatalog), scopeInstructions(tab.scope, folders)].filter(Boolean).join("\n"),
          localServer: settings.localServer || null,
        });
        // An agent that ended at once (its program is not there) said so before this answer came.
        updateTab(tabId, (current) => ({ status: current.status === "starting" ? "running" : current.status, started: true }));
        saveAgents(tabId);
      } catch (error) {
        agentReply(tabId, errorText(error), null, true);
        updateTab(tabId, () => ({ status: "failed", error: errorText(error) }));
      }
    },

    setAgentSkills: (tabId, skills) => {
      updateTab(tabId, () => ({ skills }));
      saveAgents();
    },

    setAgentScope: (tabId, scope) => {
      updateTab(tabId, () => ({ scope: normalizeScope(scope) }));
      saveAgents();
    },

    hideSkillForAgent: (tabId, skillId) => {
      updateTab(tabId, (tab) => ({
        skills: tab.skills.filter((id) => id !== skillId),
        hiddenSkills: tab.hiddenSkills.includes(skillId) ? tab.hiddenSkills : [...tab.hiddenSkills, skillId],
      }));
      saveAgents();
    },

    showSkillsForAgent: (tabId, skillId) => {
      updateTab(tabId, (tab) => ({ hiddenSkills: skillId ? tab.hiddenSkills.filter((id) => id !== skillId) : [] }));
      saveAgents();
    },

    newChat: (tabId) => {
      updateTab(tabId, () => ({ sessionId: newSessionId(), sessionCostUsd: null, threadId: null, started: false, skillsSent: [], scopeSent: [], undoneOutside: [], messages: [], resultText: "", activity: [], helpers: [], error: null }));
      saveAgents();
    },

    resetChanges: async (tabId) => {
      const { projectRoot } = get();
      if (!projectRoot) {
        return false;
      }
      try {
        await api.resetAgentChanges(projectRoot, tabId);
        updateTab(tabId, () => ({ changes: [], selectedFile: null, verification: [], verifyPlan: [], verifyWarnings: [], status: "idle", pullSince: Date.now() }));
        saveAgents();
        return true;
      } catch (error) {
        set({ alert: errorText(error) });
        return false;
      }
    },

    removeAgent: async (tabId) => {
      await get().discardTab(tabId);
      saveAgents();
    },

    runDryRun: async () => {
      const { projectRoot, prompt, settings, apiKeySet, chatgpt, chatgptModels, localModels, opencodeModels } = get();
      if (!projectRoot || !prompt.trim()) {
        return;
      }
      // The cheapest Claude model when a key is set, otherwise a model from the ChatGPT plan,
      // otherwise an open-source model.
      const dryRunModel = apiKeySet
        ? { id: ANTHROPIC_DRY_RUN_MODEL, provider: ANTHROPIC_PROVIDER }
        : chatgpt.planUsage && chatgptModels[0]
          ? { id: chatgptModels[0].id, provider: CHATGPT_PROVIDER }
          : localModels[0]
            ? { id: localModels[0].id, provider: LOCAL_PROVIDER }
            : opencodeModels[0]
              ? { id: opencodeModels[0].id, provider: OPENCODE_PROVIDER }
              : null;
      if (!dryRunModel) {
        set({ settingsOpen: true, settingsTab: "agents", alert: "Connect Anthropic, ChatGPT or an open-source model server in Settings to predict an outcome." });
        return;
      }
      const tabId = `dryrun-${Date.now().toString(36)}`;
      set({ dryRun: { tabId, status: "running", text: "" } });
      try {
        await api.startAgent({
          tabId,
          provider: dryRunModel.provider,
          model: dryRunModel.id,
          prompt,
          projectRoot,
          planOnly: true,
          promptTokens: 0,
          cliPath: settings.cliPath || null,
          codexPath: settings.codexPath || null,
          localServer: settings.localServer || null,
        });
      } catch (error) {
        set({ dryRun: { tabId, status: "failed", text: errorText(error) } });
      }
    },

    stopAgent: async (tabId) => {
      const stopped = await api.stopAgent(tabId);
      const status = findTab(tabId)?.status;
      if (!stopped && (status === "starting" || status === "running")) {
        // Nothing runs for it any more, so no event will say that it ended.
        updateTab(tabId, (tab) => ({ status: "stopped", helpers: endHelpers(tab.helpers) }));
        saveAgents(tabId);
      }
    },

    selectTab: (tabId) => {
      const { layout, activeTabId } = get();
      if (tabId === null) {
        commit(layout, { activeTabId: null });
        return;
      }
      const key = agentKey(tabId);
      // Selecting the agent that is already selected, with its chat on screen, closes the chat.
      if (tabId === activeTabId && visibleKeys(layout).includes(key)) {
        commit(groups.remove(layout, key), { activeTabId: null });
        return;
      }
      commit(groups.show(layout, key), { activeTabId: tabId });
    },

    closeAgentTab: (tabId) => commit(groups.remove(get().layout, agentKey(tabId))),

    showPane: (key, groupId) => {
      const item = parseKey(key);
      commit(groups.show(get().layout, key, groupId), item.kind === "agent" ? { activeTabId: item.id } : {});
    },

    dropPane: (key, groupId, zone) => commit(groups.drop(get().layout, key, groupId, zone)),

    focusGroup: (groupId) => {
      if (get().layout.focused !== groupId) {
        commit(groups.focus(get().layout, groupId));
      }
    },

    resizeGroups: (index, share) => set((state) => ({ layout: groups.resize(state.layout, index, share) })),

    openFile: async (path) => {
      const { projectRoot, openFiles } = get();
      if (!projectRoot) {
        return;
      }
      if (openFiles.some((file) => file.path === path)) {
        commit(groups.show(get().layout, fileKey(path)));
        return;
      }
      try {
        const opened = await api.readFile(projectRoot, path);
        if (get().projectRoot !== projectRoot || get().openFiles.some((file) => file.path === path)) {
          return; // Another project, or a second click on the same file, came first.
        }
        commit(groups.show(get().layout, fileKey(path)), {
          openFiles: [
            ...get().openFiles,
            { path, content: opened.content, savedContent: opened.content, modifiedMs: opened.modifiedMs, conflict: false, readOnly: opened.readOnly, note: opened.note },
          ],
        });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    openExternalFile: async (path, external) => {
      if (get().openFiles.some((file) => file.path === path)) {
        commit(groups.show(get().layout, fileKey(path)));
        return;
      }
      try {
        const content = await api.readExternalFile(path);
        if (get().openFiles.some((file) => file.path === path)) {
          return;
        }
        commit(groups.show(get().layout, fileKey(path)), {
          openFiles: [
            ...get().openFiles,
            { path, content, savedContent: content, modifiedMs: 0, conflict: false, readOnly: true, note: "Outside the project · read-only", external },
          ],
        });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    openProfile: async (id) => {
      const path = profilePath(id);
      if (get().openFiles.some((file) => file.path === path)) {
        commit(groups.show(get().layout, fileKey(path)), { settingsOpen: false });
        return;
      }
      try {
        const opened = await api.profileOpen(id);
        if (get().openFiles.some((file) => file.path === path)) {
          return;
        }
        commit(groups.show(get().layout, fileKey(path)), {
          openFiles: [
            ...get().openFiles,
            {
              path,
              content: opened.content,
              savedContent: opened.content,
              modifiedMs: 0,
              conflict: false,
              readOnly: false,
              note: profileNote(opened.custom),
              profile: { id, custom: opened.custom },
            },
          ],
          settingsOpen: false,
        });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    resetProfile: async (id) => {
      try {
        await api.profileReset(id);
        const opened = await api.profileOpen(id);
        set((state) => ({
          openFiles: state.openFiles.map((file) =>
            file.profile?.id === id
              ? { ...file, content: opened.content, savedContent: opened.content, note: profileNote(false), profile: { id, custom: false } }
              : file,
          ),
        }));
        await profilesChanged("Back to the built-in profile.");
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    branchVersion: 0,

    switchBranch: async (name, create) => {
      const { projectRoot } = get();
      if (!projectRoot) {
        throw new Error("Open a project first");
      }
      // Unsaved text would be left describing the other branch's file: save it, or close it, first.
      const unsaved = get()
        .openFiles.filter((file) => !file.external && !file.profile && file.content !== file.savedContent)
        .map((file) => file.path);
      if (unsaved.length > 0) {
        throw new Error(`Save or close ${unsaved.join(", ")} first: the editor has changes that are not saved.`);
      }
      const branch = await api.gitSwitchBranch(projectRoot, name, create);
      set({ branchVersion: get().branchVersion + 1 });
      void get().openProject(projectRoot);
      for (const file of get().openFiles.filter((candidate) => !candidate.external && !candidate.profile)) {
        try {
          const opened = await api.readFile(projectRoot, file.path);
          set((state) => ({
            openFiles: state.openFiles.map((candidate) =>
              candidate.path === file.path ? { ...candidate, content: opened.content, savedContent: opened.content, modifiedMs: opened.modifiedMs, conflict: false, readOnly: opened.readOnly, note: opened.note } : candidate,
            ),
          }));
        } catch {
          // Not on this branch.
          void get().closeFile(file.path);
        }
      }
      return branch;
    },

    closeFile: async (path) => {
      const file = get().openFiles.find((candidate) => candidate.path === path);
      if (file && !(await mayLoseUnsaved([file], "Close it anyway?"))) {
        return;
      }
      commit(groups.remove(get().layout, fileKey(path)), { openFiles: get().openFiles.filter((candidate) => candidate.path !== path) });
    },

    editFile: (path, content) =>
      set((state) => ({ openFiles: state.openFiles.map((file) => (file.path === path ? { ...file, content } : file)) })),

    saveFile: async (path, force = false) => {
      const { projectRoot, openFiles } = get();
      const file = openFiles.find((candidate) => candidate.path === path);
      if (file?.profile) {
        const { id } = file.profile;
        const content = file.content;
        try {
          await api.profileSave(id, content);
          set((state) => ({
            openFiles: state.openFiles.map((candidate) =>
              candidate.path === path ? { ...candidate, savedContent: content, note: profileNote(true), profile: { id, custom: true } } : candidate,
            ),
          }));
          await profilesChanged("Profile saved. Detection, Build and Run, the toolchain and the language servers use it now.");
        } catch (error) {
          set({ alert: errorText(error) });
        }
        return;
      }
      if (!projectRoot || !file || file.readOnly) {
        return;
      }
      const content = file.content;
      try {
        const modifiedMs = await api.writeFile(projectRoot, path, content, force ? null : file.modifiedMs);
        set((state) => ({
          openFiles: state.openFiles.map((candidate) => (candidate.path === path ? { ...candidate, savedContent: content, modifiedMs, conflict: false } : candidate)),
        }));
      } catch (error) {
        const message = errorText(error);
        if (message.startsWith("conflict:")) {
          set((state) => ({ openFiles: state.openFiles.map((candidate) => (candidate.path === path ? { ...candidate, conflict: true } : candidate)) }));
        } else {
          set({ alert: message });
        }
      }
    },

    reloadFile: async (path) => {
      const { projectRoot, openFiles } = get();
      const profile = openFiles.find((file) => file.path === path)?.profile;
      if (profile) {
        const opened = await api.profileOpen(profile.id).catch(() => null);
        if (opened) {
          set((state) => ({
            openFiles: state.openFiles.map((file) => (file.path === path ? { ...file, content: opened.content, savedContent: opened.content } : file)),
          }));
        }
        return;
      }
      if (!projectRoot || openFiles.find((file) => file.path === path)?.external) {
        return;
      }
      try {
        const opened = await api.readFile(projectRoot, path);
        set((state) => ({
          openFiles: state.openFiles.map((file) =>
            file.path === path
              ? { ...file, content: opened.content, savedContent: opened.content, modifiedMs: opened.modifiedMs, conflict: false, readOnly: opened.readOnly, note: opened.note }
              : file,
          ),
        }));
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    selectFile: (tabId, path) => updateTab(tabId, () => ({ selectedFile: path })),

    verifyTab: async (tabId, ignoreProjectConfig = false) => {
      const projectRoot = rootOf(tabId);
      if (!projectRoot) {
        return;
      }
      updateTab(tabId, () => ({ status: "verifying", verifyPlan: [], verification: [], verifyWarnings: [], trustRequest: null }));
      try {
        const changes = await api.changedFiles(projectRoot, tabId);
        updateTab(tabId, (tab) => ({ changes, selectedFile: tab.selectedFile ?? changes[0]?.path ?? null }));
        if (changes.length === 0) {
          // An answer without edits has nothing to build or test.
          updateTab(tabId, () => ({ status: "done" }));
          return;
        }
        const outcome = await api.runVerification(projectRoot, tabId, ignoreProjectConfig);
        if (outcome.needsTrust) {
          updateTab(tabId, () => ({ status: "done", trustRequest: outcome.needsTrust, verifyWarnings: outcome.warnings }));
          return;
        }
        const failed = outcome.steps.some((step) => step.status === "fail" || step.status === "missing");
        updateTab(tabId, () => ({ verification: outcome.steps, verifyWarnings: outcome.warnings, status: failed ? "failed" : "done" }));
      } catch (error) {
        updateTab(tabId, () => ({ status: "failed", error: errorText(error) }));
      }
    },

    trustAndVerify: async (tabId) => {
      const { projectRoot } = get();
      const request = get().tabs.find((tab) => tab.id === tabId)?.trustRequest;
      if (!projectRoot || !request) {
        return;
      }
      try {
        await api.trustProjectConfig(projectRoot, request.hash);
        await get().verifyTab(tabId);
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    cancelVerification: async (tabId) => {
      try {
        await api.cancelVerification(tabId);
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    handleVerifyPlan: (event) => updateTab(event.tabId, () => ({ verifyPlan: event.steps })),

    handleVerifyProgress: (event) =>
      updateTab(event.tabId, (tab) => ({
        verification: [...tab.verification.filter((step) => step.key !== event.step.key), event.step],
      })),

    loadToolchain: async () => {
      const { projectRoot } = get();
      if (!projectRoot) {
        set({ toolchain: null });
        return;
      }
      set({ toolchainLoading: true });
      try {
        set({ toolchain: await api.toolchainStatus(projectRoot) });
      } catch (error) {
        set({ alert: errorText(error) });
      } finally {
        set({ toolchainLoading: false });
      }
    },

    acceptTab: async (tabId, title, force) => {
      const { projectRoot } = get();
      const agent = get().tabs.find((tab) => tab.id === tabId);
      if (!projectRoot || !agent) {
        return [];
      }
      const result = await api.acceptAgent(projectRoot, tabId, agent.name, title, force);
      if (result.conflicts.length === 0) {
        // The agent stays; what it changed is its new starting point.
        updateTab(tabId, () => ({ changes: [], selectedFile: null, verification: [], verifyPlan: [], verifyWarnings: [], status: "idle", pullSince: Date.now() }));
        saveAgents();
        set({ notice: `Applied ${result.applied.length} file(s) to your project.` });
        void get().openProject(projectRoot);
        // Open editors that have no unsaved edits pick up the agent's version.
        for (const file of get().openFiles) {
          if (result.applied.includes(file.path) && file.content === file.savedContent) {
            void get().reloadFile(file.path);
          }
        }
      }
      return result.conflicts;
    },

    setAgentTask: (tabId, taskId) => {
      // A pull request is about one task: when an agent without changes starts a task, or a task
      // ends without a pull request, what was asked before no longer belongs to the next one.
      updateTab(tabId, (tab) => ({ taskId, ...(taskId === null || tab.changes.length === 0 ? { pullSince: Date.now() - 1 } : {}) }));
      saveAgents(tabId);
    },

    mergePull: async (tabId, title, push) => {
      const { projectRoot } = get();
      const tab = get().tabs.find((candidate) => candidate.id === tabId);
      if (!projectRoot || !tab) {
        throw new Error("No such agent");
      }
      const merged = await api.pullMerge(projectRoot, tabId, tab.name, title, push);
      // As after Accept: the agent goes on from its merged state, and editors show the merged files.
      updateTab(tabId, () => ({ changes: [], selectedFile: null, verification: [], verifyPlan: [], verifyWarnings: [], status: "idle", pullSince: Date.now() }));
      saveAgents();
      void get().openProject(projectRoot);
      for (const file of get().openFiles) {
        if (merged.record.files.includes(file.path) && file.content === file.savedContent) {
          void get().reloadFile(file.path);
        }
      }
      return merged;
    },

    openPullOnGithub: async (tabId, title, body) => {
      const { projectRoot } = get();
      const tab = get().tabs.find((candidate) => candidate.id === tabId);
      if (!projectRoot || !tab) {
        throw new Error("No such agent");
      }
      const record = await api.pullGithub(projectRoot, tabId, tab.name, title, body);
      updateTab(tabId, () => ({ changes: [], selectedFile: null, verification: [], verifyPlan: [], verifyWarnings: [], status: "idle", pullSince: Date.now() }));
      saveAgents();
      return record;
    },

    discardTab: async (tabId) => {
      const { projectRoot } = get();
      if (projectRoot) {
        try {
          await api.discardAgent(projectRoot, tabId);
        } catch (error) {
          set({ alert: errorText(error) });
        }
      }
      const { [tabId]: _removed, ...drafts } = get().drafts;
      commit(groups.remove(get().layout, agentKey(tabId)), {
        tabs: get().tabs.filter((tab) => tab.id !== tabId),
        drafts,
        ...(get().activeTabId === tabId ? { activeTabId: null } : {}),
      });
    },

    handleAgentEvent: (event) => {
      const { dryRun } = get();
      if (event.tabId === dryRun.tabId) {
        const message = event.payload as StreamMessage;
        if (event.kind === "message" && message.type === "result") {
          set({ dryRun: { ...dryRun, status: message.is_error ? "failed" : "done", text: message.result ?? "" } });
        } else if (event.kind === "result") {
          const result = event.payload as RunResult;
          set({ dryRun: { ...dryRun, status: result.success ? "done" : "failed", text: result.text } });
        } else if ((event.kind === "exited" || event.kind === "stopped") && dryRun.status === "running") {
          set({ dryRun: { ...dryRun, status: "failed", text: dryRun.text || "The dry run ended without a plan." } });
        }
        return;
      }

      if (event.kind === "session") {
        const threadId = (event.payload as { threadId?: string }).threadId ?? null;
        updateTab(event.tabId, () => ({ threadId }));
        saveAgents(event.tabId);
        return;
      }
      if (event.kind === "helper") {
        updateTab(event.tabId, (tab) => ({ helpers: applyHelper(tab.helpers, event.payload as HelperUpdate) }));
        return;
      }
      if (event.kind === "result") {
        const result = event.payload as RunResult;
        // OpenCode's models are billed; the ChatGPT plan and the user's own server are not.
        const billed = findTab(event.tabId)?.provider === OPENCODE_PROVIDER;
        agentReply(event.tabId, result.text, billed ? result.costUsd : null, !result.success);
        const verify = result.success && get().settings.verifyOnFinish;
        updateTab(event.tabId, (tab) => ({
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          totalInputTokens: tab.totalInputTokens + result.inputTokens,
          totalOutputTokens: tab.totalOutputTokens + result.outputTokens,
          runs: tab.runs + 1,
          turns: result.turns,
          resultText: result.text,
          helpers: endHelpers(tab.helpers),
          status: result.success ? (verify ? "verifying" : "done") : "failed",
        }));
        void enforceScope(event.tabId).then(() => {
          if (result.success && !verify) {
            void refreshChanges(event.tabId);
          }
          if (verify) {
            void get().verifyTab(event.tabId);
          }
        });
        return;
      }
      if (event.kind === "stderr" || event.kind === "error" || event.kind === "activity") {
        updateTab(event.tabId, (tab) => ({ activity: [...tab.activity.slice(-199), String(event.payload)] }));
        return;
      }
      if (event.kind === "stopped") {
        // It may have answered while its helpers were still working, which cost something.
        const partial = event.payload as { text: string; costUsd: number } | null;
        agentReply(event.tabId, partial?.text ? `${partial.text}\n\nStopped.` : "Stopped.", partial?.costUsd ?? null, true);
        updateTab(event.tabId, (tab) => ({ status: "stopped", helpers: endHelpers(tab.helpers) }));
        void enforceScope(event.tabId).then(() => refreshChanges(event.tabId));
        return;
      }
      if (event.kind === "exited") {
        const tab = findTab(event.tabId);
        if (tab && (tab.status === "running" || tab.status === "starting")) {
          const reason = tab.activity.at(-1) ?? "";
          agentReply(event.tabId, `The agent exited before finishing.${reason ? ` ${reason}` : ""}`, null, true);
          updateTab(event.tabId, (current) => ({ status: "failed", error: "The agent exited before finishing.", helpers: endHelpers(current.helpers) }));
          void enforceScope(event.tabId).then(() => refreshChanges(event.tabId));
        }
        return;
      }

      const message = event.payload as StreamMessage;
      if (message.type === "result") {
        const usage = message.usage ?? {};
        const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        agentReply(event.tabId, message.result ?? "", message.total_cost_usd ?? null, Boolean(message.is_error));
        const verify = !message.is_error && get().settings.verifyOnFinish;
        updateTab(event.tabId, (tab) => ({
          inputTokens: input,
          outputTokens: usage.output_tokens ?? 0,
          totalInputTokens: tab.totalInputTokens + input,
          totalOutputTokens: tab.totalOutputTokens + (usage.output_tokens ?? 0),
          runs: tab.runs + 1,
          turns: message.num_turns ?? 0,
          resultText: message.result ?? "",
          sessionCostUsd: message.session_cost_usd ?? message.total_cost_usd ?? tab.sessionCostUsd,
          helpers: endHelpers(tab.helpers),
          status: message.is_error ? "failed" : verify ? "verifying" : "done",
        }));
        void enforceScope(event.tabId).then(() => {
          if (!message.is_error && !verify) {
            void refreshChanges(event.tabId);
          }
          if (verify) {
            void get().verifyTab(event.tabId);
          }
        });
        return;
      }

      const line = describeMessage(message);
      if (line) {
        updateTab(event.tabId, (tab) => ({ activity: [...tab.activity.slice(-199), line] }));
      }
    },

    saveSkill: async (skill) => {
      const { userSkills, builtinSkills } = get();
      const name = skill.name.trim();
      if (!name || !skill.content.trim()) {
        set({ alert: "A skill needs a name and its instructions." });
        return;
      }
      let next: UserSkills;
      if (skill.id && builtinSkills.some((builtin) => builtin.id === skill.id)) {
        next = { ...userSkills, overrides: { ...userSkills.overrides, [skill.id]: { name, summary: skill.summary.trim(), content: skill.content } } };
      } else if (skill.id && userSkills.custom.some((custom) => custom.id === skill.id)) {
        next = {
          ...userSkills,
          custom: userSkills.custom.map((custom) => (custom.id === skill.id ? { ...custom, name, summary: skill.summary.trim(), content: skill.content } : custom)),
        };
      } else {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "skill";
        const id = `custom-${slug}-${Date.now().toString(36)}`;
        next = { ...userSkills, custom: [...userSkills.custom, { id, name, summary: skill.summary.trim(), content: skill.content, memory_line: "", only_for: [] }] };
      }
      try {
        await api.userSkillsSave(next);
        set({ userSkills: next, skillCatalog: mergeSkills(builtinSkills, next) });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    resetOrDeleteSkill: async (id) => {
      const { userSkills, builtinSkills } = get();
      const overrides = { ...userSkills.overrides };
      delete overrides[id];
      const next: UserSkills = { ...userSkills, custom: userSkills.custom.filter((custom) => custom.id !== id), overrides };
      try {
        await api.userSkillsSave(next);
        set({ userSkills: next, skillCatalog: mergeSkills(builtinSkills, next) });
        // A deleted skill leaves the agents that had it.
        if (!builtinSkills.some((builtin) => builtin.id === id)) {
          set((state) => ({ tabs: state.tabs.map((tab) => ({ ...tab, skills: tab.skills.filter((skill) => skill !== id) })) }));
          saveAgents();
        }
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    deleteSkill: async (id) => {
      const { userSkills, builtinSkills } = get();
      const builtin = builtinSkills.some((skill) => skill.id === id);
      const hidden = userSkills.hidden ?? [];
      const next: UserSkills = builtin
        ? { ...userSkills, hidden: hidden.includes(id) ? hidden : [...hidden, id] }
        : { ...userSkills, custom: userSkills.custom.filter((custom) => custom.id !== id) };
      try {
        await api.userSkillsSave(next);
        set((state) => ({
          userSkills: next,
          skillCatalog: mergeSkills(builtinSkills, next),
          // Agents that had it lose it (told with their next message); it leaves their lists too.
          tabs: state.tabs.map((tab) =>
            tab.skills.includes(id) || tab.hiddenSkills.includes(id)
              ? { ...tab, skills: tab.skills.filter((skill) => skill !== id), hiddenSkills: tab.hiddenSkills.filter((skill) => skill !== id) }
              : tab,
          ),
        }));
        saveAgents();
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    restoreSkill: async (id) => {
      const { userSkills, builtinSkills } = get();
      const next: UserSkills = { ...userSkills, hidden: (userSkills.hidden ?? []).filter((hidden) => hidden !== id) };
      try {
        await api.userSkillsSave(next);
        set({ userSkills: next, skillCatalog: mergeSkills(builtinSkills, next) });
      } catch (error) {
        set({ alert: errorText(error) });
      }
    },

    setSettingsOpen: (open, tab) => set(tab ? { settingsOpen: open, settingsTab: tab } : { settingsOpen: open }),

    saveApiKey: async (key) => {
      await api.setApiKey(ANTHROPIC_PROVIDER, key);
      set({ apiKeySet: true, notice: null, alert: null });
      void get().refreshForecast();
    },

    removeApiKey: async () => {
      await api.deleteApiKey(ANTHROPIC_PROVIDER);
      set({ apiKeySet: false });
    },

    signInChatGPT: async () => {
      set({ chatgptBusy: true });
      try {
        const chatgpt = await api.chatgptSignIn();
        set({ chatgpt });
        if (chatgpt.planUsage) {
          await loadChatGPTModels();
        } else {
          set({ alert: "Signed in, but ChatGPT plan usage was not allowed. Sign in again and allow it to run agents on your plan." });
        }
      } catch (error) {
        set({ alert: errorText(error) });
      } finally {
        set({ chatgptBusy: false });
      }
    },

    signOutChatGPT: async () => {
      try {
        await api.chatgptSignOut();
      } catch (error) {
        set({ alert: errorText(error) });
      }
      set({ chatgpt: { connected: false, email: null, planUsage: false }, chatgptModels: [] });
    },

    lengthenAgentContext: async (tabId) => {
      const { settings } = get();
      const tab = get().tabs.find((candidate) => candidate.id === tabId);
      const last = tab ? [...tab.messages].reverse().find((message) => message.role === "user" && !message.fromReview) : undefined;
      if (!tab || !settings.localServer) {
        return;
      }
      const made = await api.localLongerContext(settings.localServer, tab.model);
      await loadLocalModels(settings.localServer, true);
      updateTab(tabId, (current) => ({
        model: made.model,
        messages: [...current.messages, { role: "note", text: `Now on ${made.model}, with room for ${Math.round(made.context / 1024)}k tokens`, at: Date.now() }],
      }));
      if (last) {
        await get().sendMessage(tabId, last.text);
      }
    },

    loadOpenCode: async () => {
      set({ opencodeBusy: true });
      try {
        const status = await api.opencodeStatus();
        set({ opencode: status ?? null, opencodeError: null });
        if (status?.path && status.services.some((service) => service.connected)) {
          const models = await api.opencodeModels();
          set({
            opencodeModels: models.map((model) => ({
              id: model.id,
              label: `${model.name} · ${OPENCODE_SERVICES[model.service] ?? model.service}`,
              provider: OPENCODE_PROVIDER,
              inputCost: model.inputCost,
              outputCost: model.outputCost,
            })),
          });
        } else {
          set({ opencodeModels: [] });
        }
      } catch (error) {
        set({ opencodeError: errorText(error) });
      } finally {
        set({ opencodeBusy: false });
      }
    },

    installOpenCode: async () => {
      set({ opencodeBusy: true, opencodeError: null });
      try {
        await api.installTool("opencode");
      } catch (error) {
        set({ opencodeError: errorText(error) });
      }
      await get().loadOpenCode();
    },

    setOpenCodeKey: async (service, key) => {
      try {
        await api.opencodeSetKey(service, key);
      } catch (error) {
        set({ opencodeError: errorText(error) });
        return;
      }
      await get().loadOpenCode();
    },

    removeOpenCodeKey: async (service) => {
      try {
        await api.opencodeDeleteKey(service);
      } catch (error) {
        set({ opencodeError: errorText(error) });
        return;
      }
      await get().loadOpenCode();
    },

    connectLocalServer: async (server) => {
      const settings = { ...get().settings, localServer: server.trim().replace(/\/+$/, "") };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      set({ settings });
      if (!settings.localServer) {
        set({ localModels: [], localError: null });
        return;
      }
      await loadLocalModels(settings.localServer, false);
    },

    setThemePreference: (preference) => {
      const settings = { ...get().settings, theme: preference };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      const theme = resolveTheme(preference);
      applyTheme(theme);
      set({ settings, theme });
    },

    setSystemTheme: (theme) => {
      if (get().settings.theme !== "system") {
        return;
      }
      applyTheme(theme);
      set({ theme });
    },

    setVerifyOnFinish: (on) => {
      const settings = { ...get().settings, verifyOnFinish: on };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      set({ settings });
    },

    setCodexPath: (path) => {
      const settings = { ...get().settings, codexPath: path };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      set({ settings });
    },

    setCliPath: (path) => {
      const settings = { ...get().settings, cliPath: path };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      set({ settings });
    },

    setNotice: (notice) => set({ notice }),

    setAlert: (alert) => set({ alert }),
  };
});
