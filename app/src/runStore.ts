// State of the Build and Run buttons and the Output panel. The commands come from the language
// profiles' "run" sections; the backend streams output, diagnostics and the exit as run-* events.

import { create } from "zustand";
import { api, errorText, type MissingTool, type RunDiagnostic, type RunExit, type RunTarget, type SourceBreakpoint } from "./lib/api";
import { useStore } from "./store";
import { useDebugStore } from "./lib/debug";

export interface OutputChunk {
  stream: "stdout" | "stderr" | "build" | "command" | "info";
  text: string;
}

/** What the Run button runs: the file in the editor, or a detected project (and CMake target). */
export type RunChoice = { kind: "file" } | { kind: "project"; profile: string; directory: string; target: string | null };

export interface RunOption {
  key: string;
  label: string;
  choice: RunChoice;
}

/** A request to show a line in the editor, from a click on a compile error. */
export interface RevealRequest {
  path: string;
  line: number;
  column: number;
  nonce: number;
}

export type BottomTab = "output" | "problems" | "terminal" | "debug";

interface RunState {
  runId: number | null;
  /** Run ids only grow: events from runs older than this one (stopped by a new Run) are ignored. */
  ignoreBelow: number;
  running: boolean;
  title: string;
  chunks: OutputChunk[];
  diagnostics: RunDiagnostic[];
  exit: RunExit | null;
  /** A tool the run needs and could not find, with how to install it. */
  missingTool: MissingTool | null;
  /** null: the file in the editor when it can run, otherwise the first project. */
  choice: RunChoice | null;
  targets: Record<string, RunTarget[]>;
  outputOpen: boolean;
  /** Which tab of the bottom panel is shown. */
  bottomTab: BottomTab;
  outputHeight: number;
  reveal: RevealRequest | null;

  options: () => RunOption[];
  activeOption: () => RunOption | null;
  choose: (key: string) => void;
  loadTargets: () => Promise<void>;
  /** With `debugBreakpoints`, the program starts in the debugger (see lib/debug.ts). `again`
   *  repeats the last run's file or project, even if another file is in the editor now. */
  start: (buildOnly: boolean, debugBreakpoints?: Record<string, SourceBreakpoint[]>, again?: boolean) => Promise<void>;
  stop: () => Promise<void>;
  sendInput: (text: string) => Promise<void>;
  closeInput: () => Promise<void>;
  clear: () => void;
  setOutputOpen: (open: boolean) => void;
  /** Opens the bottom panel on a tab. */
  showBottomTab: (tab: BottomTab) => void;
  setOutputHeight: (height: number) => void;
  openDiagnostic: (diagnostic: RunDiagnostic) => Promise<void>;
  /** Shows a line of an open file (go to definition into another file). */
  revealAt: (path: string, line: number, column: number) => void;
  revealed: () => void;
  handleEvent: (name: string, payload: Record<string, unknown>) => void;
}

const HEIGHT_KEY = "agentic-ide.output-height";
const MAX_KEPT_CHARACTERS = 2_000_000;
/** Output of one kind is put together into pieces of about this size. */
const PIECE_CHARACTERS = 16_000;
/** How often the panel shows new output: a program can write thousands of lines in this time. */
const SHOW_OUTPUT_EVERY_MS = 50;
export const DEFAULT_OUTPUT_HEIGHT = 260;

const targetKey = (profile: string, directory: string) => `${profile}:${directory}`;

function initialHeight(): number {
  const stored = Number(localStorage.getItem(HEIGHT_KEY));
  return Number.isFinite(stored) && stored >= 120 ? stored : DEFAULT_OUTPUT_HEIGHT;
}

function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** The profile rule that can run this file, if any. */
export function runRuleForFile(path: string | null) {
  if (!path) {
    return null;
  }
  const name = fileName(path).toLowerCase();
  return useStore.getState().detection?.run_files.find((rule) => rule.extensions.some((extension) => name.endsWith(extension.toLowerCase()))) ?? null;
}

let nonce = 0;
/** What the last run started, for Restart while debugging (the editor may show another file by then). */
let lastStarted: { option: RunOption; file: string | null } | null = null;

/** Output that arrived and is not shown yet. */
let waiting: OutputChunk[] = [];
let showTimer: ReturnType<typeof setTimeout> | undefined;

/** Adds output to what is kept, dropping the oldest once there is too much. */
function withOutput(kept: OutputChunk[], added: OutputChunk[]): OutputChunk[] {
  const chunks = [...kept];
  for (const chunk of added) {
    const last = chunks.at(-1);
    if (last && last.stream === chunk.stream && last.text.length + chunk.text.length <= PIECE_CHARACTERS) {
      chunks[chunks.length - 1] = { stream: last.stream, text: last.text + chunk.text };
    } else {
      chunks.push(chunk);
    }
  }
  let total = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0);
  let dropped = 0;
  while (total > MAX_KEPT_CHARACTERS && dropped < chunks.length - 1) {
    total -= chunks[dropped++]!.text.length;
  }
  return chunks.slice(dropped);
}

function dropWaitingOutput() {
  clearTimeout(showTimer);
  showTimer = undefined;
  waiting = [];
}

/** Shows what arrived so far, now: before anything that must come after it. */
function showWaitingOutput() {
  const added = waiting;
  dropWaitingOutput();
  if (added.length > 0) {
    useRunStore.setState((state) => ({ chunks: withOutput(state.chunks, added) }));
  }
}

export const useRunStore = create<RunState>((set, get) => ({
  runId: null,
  ignoreBelow: 0,
  running: false,
  title: "",
  chunks: [],
  diagnostics: [],
  exit: null,
  missingTool: null,
  choice: null,
  targets: {},
  outputOpen: false,
  bottomTab: "output",
  outputHeight: initialHeight(),
  reveal: null,

  options: () => {
    const { detection, activeFilePath } = useStore.getState();
    const options: RunOption[] = [];
    const rule = runRuleForFile(activeFilePath);
    if (activeFilePath && rule) {
      options.push({ key: "file", label: `${fileName(activeFilePath)} · ${rule.name}`, choice: { kind: "file" } });
    }
    for (const language of detection?.languages ?? []) {
      if (!language.run) {
        continue;
      }
      const where = language.directory ? ` · ${language.directory}` : "";
      if (language.run.targets === "cmake") {
        const targets = get().targets[targetKey(language.id, language.directory)] ?? [];
        if (targets.length === 0) {
          options.push({
            key: `project:${language.id}:${language.directory}:`,
            label: `${language.name}${where} · project`,
            choice: { kind: "project", profile: language.id, directory: language.directory, target: null },
          });
        }
        for (const target of targets) {
          options.push({
            key: `project:${language.id}:${language.directory}:${target.name}`,
            label: `${target.name} · CMake${where}`,
            choice: { kind: "project", profile: language.id, directory: language.directory, target: target.name },
          });
        }
      } else {
        options.push({
          key: `project:${language.id}:${language.directory}:`,
          label: `${language.name}${where} · project`,
          choice: { kind: "project", profile: language.id, directory: language.directory, target: null },
        });
      }
    }
    return options;
  },

  activeOption: () => {
    const options = get().options();
    const choice = get().choice;
    if (choice) {
      const key = choice.kind === "file" ? "file" : `project:${choice.profile}:${choice.directory}:${choice.target ?? ""}`;
      const found = options.find((option) => option.key === key);
      if (found) {
        return found;
      }
      // The chosen target disappeared or the file cannot run: fall back to the same project.
      if (choice.kind === "project") {
        const sameProject = options.find((option) => option.key.startsWith(`project:${choice.profile}:${choice.directory}:`));
        if (sameProject) {
          return sameProject;
        }
      }
    }
    return options[0] ?? null;
  },

  choose: (key) => {
    const option = get().options().find((candidate) => candidate.key === key);
    if (option) {
      set({ choice: option.choice });
    }
  },

  loadTargets: async () => {
    const { projectRoot, detection } = useStore.getState();
    if (!projectRoot || !detection) {
      return;
    }
    const targets: Record<string, RunTarget[]> = {};
    for (const language of detection.languages) {
      if (language.run?.targets === "cmake") {
        try {
          targets[targetKey(language.id, language.directory)] = await api.runTargets(projectRoot, language.id, language.directory);
        } catch {
          // No build yet: the targets appear after the first Run.
        }
      }
    }
    set({ targets });
  },

  start: async (buildOnly, debugBreakpoints, again) => {
    const main = useStore.getState();
    const option = again && lastStarted ? lastStarted.option : get().activeOption();
    if (!main.projectRoot) {
      return;
    }
    if (!option) {
      main.setNotice("Nothing to run: open a source file, or a project whose language profile has a run command.");
      return;
    }

    // Like other IDEs: unsaved edits are saved before building.
    for (const file of main.openFiles) {
      if (!file.readOnly && file.content !== file.savedContent) {
        await useStore.getState().saveFile(file.path);
        const after = useStore.getState().openFiles.find((candidate) => candidate.path === file.path);
        if (after && after.content !== after.savedContent) {
          main.setAlert(`Could not save ${file.path}; resolve it before running.`);
          return;
        }
      }
    }

    const choice = option.choice;
    dropWaitingOutput();
    set((state) => ({ chunks: [], diagnostics: [], exit: null, missingTool: null, running: true, outputOpen: true, bottomTab: "output", title: option.label, runId: null, ignoreBelow: (state.runId ?? state.ignoreBelow - 1) + 1 }));
    try {
      const request = {
        projectRoot: main.projectRoot,
        mode: choice.kind,
        file: choice.kind === "file" ? (again && lastStarted ? lastStarted.file : main.activeFilePath) : null,
        profile: choice.kind === "project" ? choice.profile : null,
        directory: choice.kind === "project" ? choice.directory : "",
        target: choice.kind === "project" ? choice.target : null,
        buildOnly,
        debug: debugBreakpoints !== undefined,
      };
      lastStarted = { option, file: request.file };
      const runId = await api.runStart(request, debugBreakpoints);
      set({ runId });
    } catch (error) {
      set({ running: false, chunks: [{ stream: "info", text: `${errorText(error)}\n` }] });
    }
  },

  stop: async () => {
    await api.runStop();
  },

  sendInput: async (text) => {
    showWaitingOutput();
    set((state) => ({ chunks: withOutput(state.chunks, [{ stream: "info", text }]) }));
    await api.runInput(text);
  },

  closeInput: async () => {
    await api.runCloseInput();
  },

  clear: () => {
    dropWaitingOutput();
    set({ chunks: [], diagnostics: [] });
  },

  setOutputOpen: (open) => set({ outputOpen: open }),

  showBottomTab: (tab) => set({ outputOpen: true, bottomTab: tab }),

  setOutputHeight: (height) => {
    localStorage.setItem(HEIGHT_KEY, String(height));
    set({ outputHeight: height });
  },

  openDiagnostic: async (diagnostic) => {
    const isAbsolute = /^([a-zA-Z]:[\\/]|\/)/.test(diagnostic.file);
    if (isAbsolute) {
      useStore.getState().setNotice(`${diagnostic.file} is outside the project.`);
      return;
    }
    await useStore.getState().openFile(diagnostic.file);
    set({ reveal: { path: diagnostic.file, line: Math.max(1, diagnostic.line), column: Math.max(1, diagnostic.column), nonce: ++nonce } });
  },

  revealAt: (path, line, column) => set({ reveal: { path, line: Math.max(1, line), column: Math.max(1, column), nonce: ++nonce } }),

  revealed: () => set({ reveal: null }),

  handleEvent: (name, payload) => {
    const runId = payload.runId as number;
    if (runId < get().ignoreBelow) {
      return;
    }
    if (name === "run-output") {
      waiting.push({ stream: payload.stream as OutputChunk["stream"], text: String(payload.text ?? "") });
      showTimer ??= setTimeout(showWaitingOutput, SHOW_OUTPUT_EVERY_MS);
      return;
    }
    showWaitingOutput();
    switch (name) {
      case "run-started":
        set({ title: String(payload.title ?? ""), runId });
        break;
      case "run-diagnostics":
        set((state) => ({ diagnostics: [...state.diagnostics, ...(payload.diagnostics as RunDiagnostic[])] }));
        break;
      case "run-targets": {
        const key = targetKey(String(payload.profile), String(payload.directory ?? ""));
        set((state) => ({
          targets: { ...state.targets, [key]: payload.targets as RunTarget[] },
          choice: { kind: "project", profile: String(payload.profile), directory: String(payload.directory ?? ""), target: String(payload.selected) },
        }));
        break;
      }
      case "run-missing-tool":
        set({ missingTool: payload as unknown as MissingTool });
        break;
      case "run-exit":
        set({ running: false, exit: payload as unknown as RunExit });
        if (useDebugStore.getState().phase !== "idle") {
          useDebugStore.getState().runEnded();
        }
        break;
    }
  },
}));
