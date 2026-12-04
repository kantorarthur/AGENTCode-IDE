import { create } from "zustand";
import {
  api,
  errorText,
  type AgentEvent,
  type ChangedFile,
  type ChatGPTStatus,
  type Detection,
  type Forecast,
  type LintResult,
  type PlanEntry,
  type ProjectScan,
  type RunResult,
  type SkillInfo,
  type StepResult,
  type TokenCount,
  type ToolStatus,
  type TrustRequest,
  type VerifyPlanEvent,
  type VerifyProgressEvent,
} from "./lib/api";
import { applyTheme, resolveTheme, type Theme, type ThemePreference } from "./lib/theme";
import { ANTHROPIC_DRY_RUN_MODEL, ANTHROPIC_MODELS, ANTHROPIC_PROVIDER, CHATGPT_PROVIDER, type ModelOption } from "./lib/models";

export type TabStatus = "starting" | "running" | "verifying" | "done" | "failed" | "stopped";

export interface AgentTab {
  id: string;
  model: string;
  prompt: string;
  status: TabStatus;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  resultText: string;
  activity: string[];
  /** The steps verification will run, from the "verify-plan" event; results fill in by key. */
  verifyPlan: PlanEntry[];
  verification: StepResult[];
  verifyWarnings: string[];
  /** Set when the project config has commands the user must trust before they run. */
  trustRequest: TrustRequest | null;
  changes: ChangedFile[];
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
}

export interface DryRun {
  tabId: string | null;
  status: "idle" | "running" | "done" | "failed";
  text: string;
}

interface Settings {
  cliPath: string;
  codexPath: string;
  theme: ThemePreference;
}

interface State {
  projectRoot: string | null;
  scan: ProjectScan | null;
  detection: Detection | null;
  scanning: boolean;
  profilesDir: string;
  toolchain: ToolStatus[] | null;
  toolchainLoading: boolean;
  backend: string;
  apiKeySet: boolean;
  chatgpt: ChatGPTStatus;
  chatgptModels: ModelOption[];
  chatgptBusy: boolean;
  settingsOpen: boolean;
  settings: Settings;
  theme: Theme;
  notice: string | null;

  prompt: string;
  lint: LintResult | null;
  tokenCount: TokenCount | null;
  forecasts: Record<string, Forecast>;
  selectedModels: string[];

  tabs: AgentTab[];
  activeTabId: string | null;
  openFiles: OpenFile[];
  activeFilePath: string | null;
  dryRun: DryRun;

  skillCatalog: SkillInfo[];
  installedSkills: string[];
  skillsBusy: boolean;

  initialize: () => Promise<void>;
  openProject: (root: string) => Promise<void>;
  setPrompt: (prompt: string) => void;
  appendToPrompt: (text: string) => void;
  refreshLint: () => Promise<void>;
  refreshForecast: () => Promise<void>;
  toggleModel: (model: string) => void;
  runAgents: () => Promise<void>;
  runDryRun: () => Promise<void>;
  stopAgent: (tabId: string) => Promise<void>;
  selectTab: (tabId: string) => void;
  openFile: (path: string) => Promise<void>;
  openExternalFile: (path: string, external: ExternalSource) => Promise<void>;
  closeFile: (path: string) => void;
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
  acceptTab: (tabId: string, force: boolean) => Promise<string[]>;
  discardTab: (tabId: string) => Promise<void>;
  handleAgentEvent: (event: AgentEvent) => void;
  toggleSkill: (id: string) => Promise<void>;
  setSettingsOpen: (open: boolean) => void;
  saveApiKey: (key: string) => Promise<void>;
  removeApiKey: () => Promise<void>;
  signInChatGPT: () => Promise<void>;
  signOutChatGPT: () => Promise<void>;
  setCliPath: (path: string) => void;
  setCodexPath: (path: string) => void;
  setThemePreference: (preference: ThemePreference) => void;
  setSystemTheme: (theme: Theme) => void;
  setNotice: (notice: string | null) => void;
}

const SETTINGS_KEY = "agentic-ide.settings";

function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<Settings>;
    const theme = stored.theme === "light" || stored.theme === "dark" ? stored.theme : "system";
    return { cliPath: stored.cliPath ?? "", codexPath: stored.codexPath ?? "", theme };
  } catch {
    return { cliPath: "", codexPath: "", theme: "system" };
  }
}

function newTab(id: string, model: string, prompt: string): AgentTab {
  return {
    id,
    model,
    prompt,
    status: "starting",
    costUsd: null,
    inputTokens: 0,
    outputTokens: 0,
    turns: 0,
    resultText: "",
    activity: [],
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
function shortId(model: string): string {
  const name = (model.replace("claude-", "").split("-")[0] ?? "agent").replace(/[^a-zA-Z0-9]/g, "") || "agent";
  return `${name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** Every model the user can run right now, across providers. */
export function allModels(state: { chatgptModels: ModelOption[] }): ModelOption[] {
  return [...ANTHROPIC_MODELS, ...state.chatgptModels];
}

export function modelLabel(state: { chatgptModels: ModelOption[] }, id: string): string {
  return allModels(state).find((model) => model.id === id)?.label ?? id;
}

interface StreamMessage {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  usage?: Record<string, number>;
  message?: { content?: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown> }> };
}

// One short line per assistant step, shown while the agent works.
function describeMessage(message: StreamMessage): string | null {
  if (message.type !== "assistant") {
    return null;
  }
  for (const block of message.message?.content ?? []) {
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
  const updateTab = (tabId: string, change: (tab: AgentTab) => Partial<AgentTab>) =>
    set((state) => ({ tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, ...change(tab) } : tab)) }));

  const knownFiles = () => get().scan?.files.map((file) => file.path) ?? [];

  const loadChatGPTModels = async () => {
    try {
      const models = await api.chatgptModels();
      set({ chatgptModels: models.map((model) => ({ id: model.slug, label: model.displayName, provider: CHATGPT_PROVIDER })) });
    } catch (error) {
      set({ notice: errorText(error) });
    }
  };
  // The C++ skills (the only skills for now) use the C++ standard of the project.
  const cxxStandard = () => get().scan?.toolchain.cxx_standard ?? "";
  const languageVersions = () => get().detection?.languages.map((language) => language.version).filter((version) => version !== "") ?? [];
  const sourceExtensions = () => get().scan?.extensions ?? [];

  return {
    projectRoot: null,
    scan: null,
    detection: null,
    scanning: false,
    profilesDir: "",
    toolchain: null,
    toolchainLoading: false,
    backend: "",
    apiKeySet: false,
    chatgpt: { connected: false, email: null, planUsage: false },
    chatgptModels: [],
    chatgptBusy: false,
    settingsOpen: false,
    settings: initialSettings,
    theme: resolveTheme(initialSettings.theme),
    notice: null,

    prompt: "",
    lint: null,
    tokenCount: null,
    forecasts: {},
    selectedModels: ANTHROPIC_MODELS.map((model) => model.id),

    tabs: [],
    activeTabId: null,
    openFiles: [],
    activeFilePath: null,
    dryRun: { tabId: null, status: "idle", text: "" },

    skillCatalog: [],
    installedSkills: [],
    skillsBusy: false,

    initialize: async () => {
      try {
        const [info, catalog, keySet, chatgpt, profilesDir] = await Promise.all([
          api.coreInfo(),
          api.skillsCatalog(),
          api.apiKeyStatus(ANTHROPIC_PROVIDER),
          api.chatgptStatus(),
          api.profilesDirectory(),
        ]);
        set({ backend: info.scan_backend, skillCatalog: catalog.skills, apiKeySet: keySet, chatgpt, profilesDir });
        if (chatgpt.connected && chatgpt.planUsage) {
          await loadChatGPTModels();
        }
      } catch (error) {
        set({ notice: errorText(error) });
      }
    },

    openProject: async (root) => {
      const reopening = get().projectRoot === root;
      // One update: nothing may see the new project with the old project's files still open.
      set({
        projectRoot: root,
        scanning: true,
        scan: null,
        toolchain: null,
        ...(reopening ? {} : { tabs: [], activeTabId: null, openFiles: [], activeFilePath: null, detection: null }),
      });
      try {
        const [scan, detection, installed] = await Promise.all([
          api.scanProject(root, get().profilesDir),
          api.detectProject(root),
          api.skillsInstalled(root),
        ]);
        set({ scan, detection, installedSkills: installed.installed });
        const problems = [...detection.profile_errors, ...(detection.config.error ? [detection.config.error] : [])];
        if (problems.length > 0) {
          set({ notice: problems.join("\n") });
        }
        void get().refreshLint();
        void get().refreshForecast();
      } catch (error) {
        set({ notice: errorText(error) });
      } finally {
        set({ scanning: false });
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
        set({ notice: errorText(error) });
      }
    },

    refreshForecast: async () => {
      const { prompt, projectRoot, selectedModels } = get();
      if (!prompt.trim() || !projectRoot) {
        set({ forecasts: {}, tokenCount: null });
        return;
      }
      try {
        // Only Anthropic models are billed per token; ChatGPT runs use the plan allowance.
        const billed = selectedModels.filter((model) => ANTHROPIC_MODELS.some((option) => option.id === model));
        const countModel = billed[0] ?? ANTHROPIC_MODELS[0]!.id;
        const tokenCount = await api.countPromptTokens(projectRoot, countModel, prompt);
        const results = await Promise.all(billed.map((model) => api.forecast(projectRoot, model, prompt, tokenCount.tokens)));
        set({ tokenCount, forecasts: Object.fromEntries(results.map((forecast) => [forecast.model, forecast])) });
      } catch (error) {
        set({ notice: errorText(error) });
      }
    },

    toggleModel: (model) => {
      set((state) => ({
        selectedModels: state.selectedModels.includes(model)
          ? state.selectedModels.filter((selected) => selected !== model)
          : [...state.selectedModels, model],
      }));
      void get().refreshForecast();
    },

    runAgents: async () => {
      const { projectRoot, prompt, selectedModels, tokenCount, settings, apiKeySet, chatgpt } = get();
      if (!projectRoot || !prompt.trim() || selectedModels.length === 0) {
        return;
      }
      const options = selectedModels
        .map((id) => allModels(get()).find((model) => model.id === id))
        .filter((model): model is ModelOption => model !== undefined);
      if (options.some((model) => model.provider === ANTHROPIC_PROVIDER) && !apiKeySet) {
        set({ settingsOpen: true, notice: "Add your Anthropic API key to run Claude agents." });
        return;
      }
      if (options.some((model) => model.provider === CHATGPT_PROVIDER) && !chatgpt.planUsage) {
        set({ settingsOpen: true, notice: "Sign in with ChatGPT to run ChatGPT agents." });
        return;
      }

      for (const option of options) {
        const model = option.id;
        const tabId = shortId(model);
        set((state) => ({ tabs: [...state.tabs, newTab(tabId, model, prompt)], activeTabId: tabId, activeFilePath: null }));
        try {
          await api.startAgent({
            tabId,
            provider: option.provider,
            model,
            prompt,
            projectRoot,
            planOnly: false,
            promptTokens: tokenCount?.tokens ?? 0,
            cliPath: settings.cliPath || null,
            codexPath: settings.codexPath || null,
          });
          updateTab(tabId, () => ({ status: "running" }));
        } catch (error) {
          updateTab(tabId, () => ({ status: "failed", error: errorText(error) }));
        }
      }
    },

    runDryRun: async () => {
      const { projectRoot, prompt, settings, apiKeySet, chatgpt, chatgptModels } = get();
      if (!projectRoot || !prompt.trim()) {
        return;
      }
      // The cheapest Claude model when a key is set, otherwise a model from the ChatGPT plan.
      const dryRunModel = apiKeySet
        ? { id: ANTHROPIC_DRY_RUN_MODEL, provider: ANTHROPIC_PROVIDER }
        : chatgpt.planUsage && chatgptModels[0]
          ? { id: chatgptModels[0].id, provider: CHATGPT_PROVIDER }
          : null;
      if (!dryRunModel) {
        set({ settingsOpen: true, notice: "Connect Anthropic or ChatGPT to predict an outcome." });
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
        });
      } catch (error) {
        set({ dryRun: { tabId, status: "failed", text: errorText(error) } });
      }
    },

    stopAgent: async (tabId) => {
      await api.stopAgent(tabId);
    },

    selectTab: (tabId) => set({ activeTabId: tabId, activeFilePath: null }),

    openFile: async (path) => {
      const { projectRoot, openFiles } = get();
      if (!projectRoot) {
        return;
      }
      if (openFiles.some((file) => file.path === path)) {
        set({ activeFilePath: path });
        return;
      }
      try {
        const opened = await api.readFile(projectRoot, path);
        set((state) => ({
          openFiles: [
            ...state.openFiles,
            { path, content: opened.content, savedContent: opened.content, modifiedMs: opened.modifiedMs, conflict: false, readOnly: opened.readOnly, note: opened.note },
          ],
          activeFilePath: path,
        }));
      } catch (error) {
        set({ notice: errorText(error) });
      }
    },

    openExternalFile: async (path, external) => {
      if (get().openFiles.some((file) => file.path === path)) {
        set({ activeFilePath: path });
        return;
      }
      try {
        const content = await api.readExternalFile(path);
        set((state) => ({
          openFiles: [
            ...state.openFiles,
            { path, content, savedContent: content, modifiedMs: 0, conflict: false, readOnly: true, note: "Outside the project · read-only", external },
          ],
          activeFilePath: path,
        }));
      } catch (error) {
        set({ notice: errorText(error) });
      }
    },

    closeFile: (path) => {
      const file = get().openFiles.find((candidate) => candidate.path === path);
      if (file && file.content !== file.savedContent && !window.confirm(`${path} has unsaved changes. Close it anyway?`)) {
        return;
      }
      set((state) => {
        const openFiles = state.openFiles.filter((candidate) => candidate.path !== path);
        const index = state.openFiles.findIndex((candidate) => candidate.path === path);
        const neighbour = openFiles[Math.min(index, openFiles.length - 1)]?.path ?? null;
        return { openFiles, activeFilePath: state.activeFilePath === path ? neighbour : state.activeFilePath };
      });
    },

    editFile: (path, content) =>
      set((state) => ({ openFiles: state.openFiles.map((file) => (file.path === path ? { ...file, content } : file)) })),

    saveFile: async (path, force = false) => {
      const { projectRoot, openFiles } = get();
      const file = openFiles.find((candidate) => candidate.path === path);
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
          set({ notice: message });
        }
      }
    },

    reloadFile: async (path) => {
      const { projectRoot, openFiles } = get();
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
        set({ notice: errorText(error) });
      }
    },

    selectFile: (tabId, path) => updateTab(tabId, () => ({ selectedFile: path })),

    verifyTab: async (tabId, ignoreProjectConfig = false) => {
      const { projectRoot } = get();
      if (!projectRoot) {
        return;
      }
      updateTab(tabId, () => ({ status: "verifying", verifyPlan: [], verification: [], verifyWarnings: [], trustRequest: null }));
      try {
        const changes = await api.changedFiles(projectRoot, tabId);
        updateTab(tabId, (tab) => ({ changes, selectedFile: tab.selectedFile ?? changes[0]?.path ?? null }));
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
        set({ notice: errorText(error) });
      }
    },

    cancelVerification: async (tabId) => {
      try {
        await api.cancelVerification(tabId);
      } catch (error) {
        set({ notice: errorText(error) });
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
        set({ notice: errorText(error) });
      } finally {
        set({ toolchainLoading: false });
      }
    },

    acceptTab: async (tabId, force) => {
      const { projectRoot } = get();
      if (!projectRoot) {
        return [];
      }
      const result = await api.acceptAgent(projectRoot, tabId, force);
      if (result.conflicts.length === 0) {
        set((state) => ({
          tabs: state.tabs.filter((tab) => tab.id !== tabId),
          activeTabId: state.activeTabId === tabId ? (state.tabs.find((tab) => tab.id !== tabId)?.id ?? null) : state.activeTabId,
          notice: `Applied ${result.applied.length} file(s) to your project.`,
        }));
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

    discardTab: async (tabId) => {
      const { projectRoot } = get();
      if (projectRoot) {
        try {
          await api.discardAgent(projectRoot, tabId);
        } catch (error) {
          set({ notice: errorText(error) });
        }
      }
      set((state) => {
        const tabs = state.tabs.filter((tab) => tab.id !== tabId);
        return { tabs, activeTabId: state.activeTabId === tabId ? (tabs[0]?.id ?? null) : state.activeTabId };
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

      if (event.kind === "result") {
        const result = event.payload as RunResult;
        updateTab(event.tabId, () => ({
          costUsd: result.costUsd,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          turns: result.turns,
          resultText: result.text,
          status: result.success ? "verifying" : "failed",
        }));
        if (result.success) {
          void get().verifyTab(event.tabId);
        }
        return;
      }
      if (event.kind === "stderr" || event.kind === "error" || event.kind === "activity") {
        updateTab(event.tabId, (tab) => ({ activity: [...tab.activity.slice(-199), String(event.payload)] }));
        return;
      }
      if (event.kind === "stopped") {
        updateTab(event.tabId, () => ({ status: "stopped" }));
        return;
      }
      if (event.kind === "exited") {
        const tab = get().tabs.find((candidate) => candidate.id === event.tabId);
        if (tab && tab.status === "running") {
          updateTab(event.tabId, () => ({ status: "failed", error: "The agent exited before finishing." }));
        }
        return;
      }

      const message = event.payload as StreamMessage;
      if (message.type === "result") {
        const usage = message.usage ?? {};
        const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        updateTab(event.tabId, () => ({
          costUsd: message.total_cost_usd ?? null,
          inputTokens: input,
          outputTokens: usage.output_tokens ?? 0,
          turns: message.num_turns ?? 0,
          resultText: message.result ?? "",
          status: message.is_error ? "failed" : "verifying",
        }));
        if (!message.is_error) {
          void get().verifyTab(event.tabId);
        }
        return;
      }

      const line = describeMessage(message);
      if (line) {
        updateTab(event.tabId, (tab) => ({ activity: [...tab.activity.slice(-199), line] }));
      }
    },

    toggleSkill: async (id) => {
      const { projectRoot, installedSkills, skillCatalog, detection } = get();
      if (!projectRoot) {
        return;
      }
      const skill = skillCatalog.find((candidate) => candidate.id === id);
      const turningOn = !installedSkills.includes(id);
      if (turningOn && skill && !skillFitsProject(skill, detection)) {
        set({ notice: `${skill.name} is only for C and C++ projects.` });
        return;
      }
      const enabled = installedSkills.includes(id) ? installedSkills.filter((skill) => skill !== id) : [...installedSkills, id];
      set({ skillsBusy: true });
      try {
        const result = await api.applySkills(projectRoot, enabled, cxxStandard());
        const installed = await api.skillsInstalled(projectRoot);
        set({ installedSkills: installed.installed });
        if (result.kept_modified.length > 0) {
          set({ notice: `Kept skills you edited by hand: ${result.kept_modified.join(", ")}` });
        }
        void get().refreshForecast();
      } catch (error) {
        set({ notice: errorText(error) });
      } finally {
        set({ skillsBusy: false });
      }
    },

    setSettingsOpen: (open) => set({ settingsOpen: open }),

    saveApiKey: async (key) => {
      await api.setApiKey(ANTHROPIC_PROVIDER, key);
      set({ apiKeySet: true, notice: null });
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
          set({ notice: "Signed in, but ChatGPT plan usage was not allowed. Sign in again and allow it to run agents on your plan." });
        }
      } catch (error) {
        set({ notice: errorText(error) });
      } finally {
        set({ chatgptBusy: false });
      }
    },

    signOutChatGPT: async () => {
      try {
        await api.chatgptSignOut();
      } catch (error) {
        set({ notice: errorText(error) });
      }
      set((state) => ({
        chatgpt: { connected: false, email: null, planUsage: false },
        chatgptModels: [],
        selectedModels: state.selectedModels.filter((id) => ANTHROPIC_MODELS.some((model) => model.id === id)),
      }));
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
  };
});
