// The debugger: breakpoints, the paused program's threads, call stack, variables and watches.
//
// The backend (debug.rs) runs one debug session at a time through the Debug Adapter Protocol
// (lldb-dap, GDB, debugpy or delve). Debug builds the program like Run (runStore) and its output
// and input stay in the Output panel; this store follows the session's events and asks the debugger
// for what the Debug tab and the editor show.

import { create } from "zustand";
import * as monaco from "monaco-editor";
import { api, errorText, type DapBreakpoint, type SourceBreakpoint } from "./api";
import { useStore } from "../store";
import { useRunStore } from "../runStore";

export interface Breakpoint {
  line: number;
  /** null until the debugger says whether it could place it (it can when the line has code). */
  verified: boolean | null;
  /** The debugger's id, to match its later "breakpoint changed" events. */
  id?: number;
  message?: string;
}

export interface StackFrame {
  id: number;
  name: string;
  /** Project-relative when the file is in the project, otherwise as the debugger gave it. */
  path: string | null;
  inProject: boolean;
  line: number;
  column: number;
}

export interface Scope {
  name: string;
  variablesReference: number;
  expensive: boolean;
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}

export interface WatchResult {
  value: string;
  failed: boolean;
  variablesReference: number;
}

export type DebugPhase = "idle" | "starting" | "running" | "paused";

interface DebugState {
  /** Project-relative path -> breakpoints, kept per project between sessions. */
  breakpoints: Record<string, Breakpoint[]>;
  phase: DebugPhase;
  adapter: string;
  /** The thread that stopped: stepping and Continue act on it. */
  threadId: number | null;
  threads: { id: number; name: string }[];
  /** Why the program is paused: "breakpoint", "step", "exception"... and the debugger's text. */
  stopReason: string;
  stopText: string;
  frames: StackFrame[];
  selectedFrameId: number | null;
  scopes: Scope[];
  watches: string[];
  watchResults: Record<string, WatchResult>;
  /** Grows at every stop: variable trees fetched for an older stop are stale. */
  generation: number;
  /** The line the editor marks: the selected frame's. */
  location: { path: string; line: number } | null;

  toggleBreakpoint: (path: string, line: number) => void;
  /** The editor moved breakpoints with an edit (lines added or removed above them). */
  moveBreakpoints: (path: string, lines: number[]) => void;
  clearBreakpoints: () => void;
  /** `again`: the same file or project as the last run (Restart). */
  start: (again?: boolean) => Promise<void>;
  continue: () => Promise<void>;
  pause: () => Promise<void>;
  step: (kind: "next" | "stepIn" | "stepOut") => Promise<void>;
  restart: () => Promise<void>;
  selectFrame: (frameId: number) => Promise<void>;
  variables: (reference: number) => Promise<Variable[]>;
  evaluate: (expression: string, context: "watch" | "hover" | "repl") => Promise<WatchResult>;
  addWatch: (expression: string) => void;
  removeWatch: (expression: string) => void;
  /** F5: starts debugging, or continues a paused program. */
  startOrContinue: () => Promise<void>;
  handleEvent: (name: string, payload: Record<string, any>) => void;
  /** The run behind the session ended (also a failed build before the debugger started). */
  runEnded: () => void;
}

const BREAKPOINTS_KEY = "agentic-ide.breakpoints";
const WATCHES_KEY = "agentic-ide.watches";

function readStored<T>(key: string): Record<string, T> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}") as unknown;
    return stored && typeof stored === "object" ? (stored as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeStored<T>(key: string, root: string | null, value: T) {
  if (!root) {
    return;
  }
  try {
    const all = readStored<T>(key);
    all[root] = value;
    localStorage.setItem(key, JSON.stringify(all));
  } catch {
    // Without storage they last until the app closes.
  }
}

function loadBreakpoints(root: string | null): Record<string, Breakpoint[]> {
  const stored = root ? readStored<Record<string, number[]>>(BREAKPOINTS_KEY)[root] : undefined;
  const breakpoints: Record<string, Breakpoint[]> = {};
  for (const [path, lines] of Object.entries(stored ?? {})) {
    if (Array.isArray(lines)) {
      breakpoints[path] = lines.filter((line) => Number.isInteger(line) && line > 0).map((line) => ({ line, verified: null }));
    }
  }
  return breakpoints;
}

function saveBreakpoints(breakpoints: Record<string, Breakpoint[]>) {
  const lines: Record<string, number[]> = {};
  for (const [path, list] of Object.entries(breakpoints)) {
    if (list.length > 0) {
      lines[path] = list.map((breakpoint) => breakpoint.line);
    }
  }
  writeStored(BREAKPOINTS_KEY, useStore.getState().projectRoot, lines);
}

function loadWatches(root: string | null): string[] {
  const stored = root ? readStored<string[]>(WATCHES_KEY)[root] : undefined;
  return Array.isArray(stored) ? stored.filter((watch) => typeof watch === "string") : [];
}

/** The project-relative path of a file the debugger names, or null outside the project. */
export function projectPath(absolute: string, root: string | null): string | null {
  if (!root) {
    return null;
  }
  const windows = /^[a-zA-Z]:[\\/]/.test(absolute) || absolute.includes("\\");
  const normalize = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  const file = normalize(absolute);
  const folder = normalize(root) + "/";
  const inside = windows ? file.toLowerCase().startsWith(folder.toLowerCase()) : file.startsWith(folder);
  return inside ? file.slice(folder.length) : null;
}

function forDebugger(list: Breakpoint[]): SourceBreakpoint[] {
  return list.map((breakpoint) => ({ line: breakpoint.line }));
}

/** The debugger's answer, in the same order as the request, onto our breakpoints. */
function placed(list: Breakpoint[], answer: DapBreakpoint[]): Breakpoint[] {
  return list.map((breakpoint, index) => {
    const result = answer[index];
    if (!result) {
      return breakpoint;
    }
    return { line: result.line ?? breakpoint.line, verified: result.verified, id: result.id, message: result.message };
  });
}

const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Sends one file's breakpoints to a running session, once edits pause. */
function pushBreakpoints(path: string) {
  clearTimeout(pushTimers.get(path));
  pushTimers.set(
    path,
    setTimeout(() => {
      pushTimers.delete(path);
      const state = useDebugStore.getState();
      if (state.phase !== "running" && state.phase !== "paused") {
        return;
      }
      const list = state.breakpoints[path] ?? [];
      api
        .debugSetBreakpoints(path, forDebugger(list))
        .then((answer) => {
          const current = useDebugStore.getState().breakpoints[path] ?? [];
          // Only if nothing changed meanwhile (another push follows otherwise).
          if (current.length === list.length && current.every((breakpoint, index) => breakpoint.line === list[index]?.line)) {
            useDebugStore.setState((state) => ({ breakpoints: { ...state.breakpoints, [path]: placed(current, answer.breakpoints ?? []) } }));
          }
        })
        .catch(() => undefined);
    }, 250),
  );
}

function sameLines(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

let restartAfterEnd = false;

export const useDebugStore = create<DebugState>((set, get) => ({
  // Loaded by startDebugger(): this module is imported while the main store is still being created.
  breakpoints: {},
  phase: "idle",
  adapter: "",
  threadId: null,
  threads: [],
  stopReason: "",
  stopText: "",
  frames: [],
  selectedFrameId: null,
  scopes: [],
  watches: [],
  watchResults: {},
  generation: 0,
  location: null,

  toggleBreakpoint: (path, line) => {
    const list = get().breakpoints[path] ?? [];
    const exists = list.some((breakpoint) => breakpoint.line === line);
    const next = exists ? list.filter((breakpoint) => breakpoint.line !== line) : [...list, { line, verified: null }].sort((left, right) => left.line - right.line);
    const breakpoints = { ...get().breakpoints, [path]: next };
    if (next.length === 0) {
      delete breakpoints[path];
    }
    set({ breakpoints });
    saveBreakpoints(breakpoints);
    pushBreakpoints(path);
  },

  moveBreakpoints: (path, lines) => {
    const list = get().breakpoints[path] ?? [];
    const unique = [...new Set(lines)].sort((left, right) => left - right);
    if (sameLines(list.map((breakpoint) => breakpoint.line), unique)) {
      return;
    }
    const breakpoints = { ...get().breakpoints, [path]: unique.map((line) => ({ line, verified: null })) };
    set({ breakpoints });
    saveBreakpoints(breakpoints);
    pushBreakpoints(path);
  },

  clearBreakpoints: () => {
    const paths = Object.keys(get().breakpoints);
    set({ breakpoints: {} });
    saveBreakpoints({});
    for (const path of paths) {
      pushBreakpoints(path);
    }
  },

  start: async (again) => {
    const run = useRunStore.getState();
    if (run.running) {
      return;
    }
    // Placed again by this session: until then they are just requested.
    const breakpoints: Record<string, Breakpoint[]> = {};
    for (const [path, list] of Object.entries(get().breakpoints)) {
      breakpoints[path] = list.map((breakpoint) => ({ line: breakpoint.line, verified: null }));
    }
    set({ phase: "starting", adapter: "", breakpoints, threadId: null, threads: [], frames: [], selectedFrameId: null, scopes: [], watchResults: {}, location: null, stopReason: "", stopText: "" });
    const requested: Record<string, SourceBreakpoint[]> = {};
    for (const [path, list] of Object.entries(breakpoints)) {
      requested[path] = forDebugger(list);
    }
    await run.start(false, requested, again);
    if (!useRunStore.getState().running) {
      set({ phase: "idle" });
    }
  },

  continue: async () => {
    const { threadId, phase } = get();
    if (phase !== "paused") {
      return;
    }
    set({ phase: "running", location: null });
    await api.debugRequest("continue", { threadId: threadId ?? 0 }).catch((error) => useStore.getState().setNotice(errorText(error)));
  },

  pause: async () => {
    if (get().phase !== "running") {
      return;
    }
    let threadId = get().threadId;
    if (threadId === null) {
      const answer = await api.debugRequest<{ threads: { id: number }[] }>("threads").catch(() => null);
      threadId = answer?.threads[0]?.id ?? 1;
    }
    await api.debugRequest("pause", { threadId }).catch((error) => useStore.getState().setNotice(errorText(error)));
  },

  step: async (kind) => {
    const { threadId, phase } = get();
    if (phase !== "paused" || threadId === null) {
      return;
    }
    set({ phase: "running" });
    await api.debugRequest(kind, { threadId }).catch((error) => {
      set({ phase: "paused" });
      useStore.getState().setNotice(errorText(error));
    });
  },

  restart: async () => {
    if (get().phase === "idle") {
      await get().start();
      return;
    }
    // Started again once the session has ended (run-exit).
    restartAfterEnd = true;
    await useRunStore.getState().stop();
  },

  selectFrame: async (frameId) => {
    const frame = get().frames.find((candidate) => candidate.id === frameId);
    if (!frame) {
      return;
    }
    const location = frame.path && frame.inProject ? { path: frame.path, line: frame.line } : null;
    set({ selectedFrameId: frameId, scopes: [], location });
    if (location) {
      await useStore.getState().openFile(location.path);
      useRunStore.getState().revealAt(location.path, location.line, Math.max(1, frame.column));
    }
    const generation = get().generation;
    const answer = await api.debugRequest<{ scopes: Scope[] }>("scopes", { frameId }).catch(() => ({ scopes: [] as Scope[] }));
    if (get().generation === generation && get().selectedFrameId === frameId) {
      set({ scopes: answer.scopes ?? [] });
    }
    void refreshWatches();
  },

  variables: async (reference) => {
    if (reference <= 0) {
      return [];
    }
    const answer = await api.debugRequest<{ variables: Variable[] }>("variables", { variablesReference: reference });
    return answer.variables ?? [];
  },

  evaluate: async (expression, context) => {
    try {
      const answer = await api.debugRequest<{ result: string; variablesReference?: number }>("evaluate", { expression, frameId: get().selectedFrameId ?? undefined, context });
      return { value: answer.result, failed: false, variablesReference: answer.variablesReference ?? 0 };
    } catch (error) {
      return { value: errorText(error), failed: true, variablesReference: 0 };
    }
  },

  addWatch: (expression) => {
    const text = expression.trim();
    if (!text || get().watches.includes(text)) {
      return;
    }
    const watches = [...get().watches, text];
    set({ watches });
    writeStored(WATCHES_KEY, useStore.getState().projectRoot, watches);
    void refreshWatches();
  },

  removeWatch: (expression) => {
    const watches = get().watches.filter((watch) => watch !== expression);
    set({ watches });
    writeStored(WATCHES_KEY, useStore.getState().projectRoot, watches);
  },

  startOrContinue: async () => {
    const phase = get().phase;
    if (phase === "paused") {
      await get().continue();
    } else if (phase === "idle" && !useRunStore.getState().running) {
      await get().start();
    }
  },

  handleEvent: (name, payload) => {
    if (name === "debug-status") {
      if (payload.state === "running") {
        set({ phase: get().phase === "paused" ? "paused" : "running", adapter: String(payload.adapter ?? "") });
      }
      // The end arrives as the run's exit (runStore), also when the build fails first.
      return;
    }
    const body = (payload.body ?? {}) as Record<string, any>;
    switch (payload.event) {
      case "stopped":
        void onStopped(body);
        break;
      case "continued":
        if (body.allThreadsContinued !== false || body.threadId === get().threadId) {
          set({ phase: "running", location: null });
        }
        break;
      case "breakpoints": {
        const path = String(body.path ?? "");
        const list = get().breakpoints[path];
        if (list) {
          set({ breakpoints: { ...get().breakpoints, [path]: placed(list, (body.breakpoints ?? []) as DapBreakpoint[]) } });
        }
        break;
      }
      case "breakpoint": {
        // A breakpoint the debugger placed later (a library loaded) or moved.
        const changed = body.breakpoint as DapBreakpoint | undefined;
        if (!changed || changed.id === undefined) {
          break;
        }
        const breakpoints = { ...get().breakpoints };
        for (const [path, list] of Object.entries(breakpoints)) {
          if (list.some((breakpoint) => breakpoint.id === changed.id)) {
            breakpoints[path] = list.map((breakpoint) => (breakpoint.id === changed.id ? { ...breakpoint, verified: changed.verified, line: changed.line ?? breakpoint.line, message: changed.message } : breakpoint));
          }
        }
        set({ breakpoints });
        break;
      }
      case "output": {
        // The debugger's own messages (the program's output is already in the panel).
        const text = String(body.output ?? "");
        if (text.trim() && body.category !== "telemetry") {
          useRunStore.getState().handleEvent("run-output", { runId: useRunStore.getState().runId ?? 0, stream: "info", text });
        }
        break;
      }
    }
  },

  runEnded: () => {
    set({ phase: "idle", threadId: null, threads: [], frames: [], selectedFrameId: null, scopes: [], location: null, stopReason: "", stopText: "", generation: get().generation + 1 });
    if (restartAfterEnd) {
      restartAfterEnd = false;
      void get().start(true);
    }
  },
}));

/** The program stopped (breakpoint, step, pause, exception): load where, and show it. */
async function onStopped(body: Record<string, any>) {
  const generation = useDebugStore.getState().generation + 1;
  const threadId = typeof body.threadId === "number" ? body.threadId : useDebugStore.getState().threadId;
  useDebugStore.setState({ phase: "paused", generation, threadId, stopReason: String(body.reason ?? ""), stopText: String(body.text ?? body.description ?? ""), frames: [], scopes: [], selectedFrameId: null });
  const root = useStore.getState().projectRoot;
  const [threads, stack] = await Promise.all([
    api.debugRequest<{ threads: { id: number; name: string }[] }>("threads").catch(() => ({ threads: [] })),
    threadId === null ? Promise.resolve({ stackFrames: [] }) : api.debugRequest<{ stackFrames: any[] }>("stackTrace", { threadId, startFrame: 0, levels: 64 }).catch(() => ({ stackFrames: [] })),
  ]);
  if (useDebugStore.getState().generation !== generation) {
    return;
  }
  const frames: StackFrame[] = (stack.stackFrames ?? []).map((frame) => {
    const absolute = typeof frame.source?.path === "string" ? frame.source.path : null;
    const relative = absolute ? projectPath(absolute, root) : null;
    return { id: frame.id, name: String(frame.name ?? "?"), path: relative ?? absolute ?? (frame.source?.name ? String(frame.source.name) : null), inProject: relative !== null, line: frame.line ?? 0, column: frame.column ?? 1 };
  });
  useDebugStore.setState({ threads: threads.threads ?? [], frames });
  useRunStore.getState().showBottomTab("debug");
  // The top frame, unless it is outside the project (inside the standard library): then the first of the project's.
  const shown = frames.find((frame) => frame.inProject) ?? frames[0];
  if (shown) {
    await useDebugStore.getState().selectFrame(shown.id);
  }
}

async function refreshWatches() {
  const { watches, generation, phase } = useDebugStore.getState();
  if (phase !== "paused") {
    return;
  }
  const results: Record<string, WatchResult> = {};
  for (const watch of watches) {
    results[watch] = await useDebugStore.getState().evaluate(watch, "watch");
  }
  if (useDebugStore.getState().generation === generation) {
    useDebugStore.setState({ watchResults: results });
  }
}

/** The expression under the mouse: a name with its members (`order.price`, `node->next`, `ns::value`). */
export function expressionAt(lineText: string, column: number): string | null {
  const pattern = /[A-Za-z_$][\w$]*(?:(?:\.|->|::)[A-Za-z_$][\w$]*)*/g;
  for (const match of lineText.matchAll(pattern)) {
    const start = (match.index ?? 0) + 1;
    const end = start + match[0].length;
    if (column >= start && column <= end) {
      // Up to the end of the word under the mouse: hovering `order` in `order.price` shows `order`.
      const rest = lineText.slice(column - 1);
      const word = /^[\w$]*/.exec(rest)?.[0] ?? "";
      return lineText.slice(start - 1, column - 1 + word.length) || null;
    }
  }
  return null;
}

let started = false;

/** Debug events, breakpoints per project, and the value of an expression on hover while paused. */
export function startDebugger() {
  if (started) {
    return;
  }
  started = true;
  let root = useStore.getState().projectRoot;
  useDebugStore.setState({ breakpoints: loadBreakpoints(root), watches: loadWatches(root) });
  useStore.subscribe((state) => {
    if (state.projectRoot !== root) {
      root = state.projectRoot;
      useDebugStore.setState({ breakpoints: loadBreakpoints(root), watches: loadWatches(root), watchResults: {} });
    }
  });
  monaco.languages.registerHoverProvider("*", {
    provideHover: async (model, position) => {
      if (useDebugStore.getState().phase !== "paused") {
        return null;
      }
      const expression = expressionAt(model.getLineContent(position.lineNumber), position.column);
      if (!expression || /^(if|for|while|return|const|int|auto|void|def|let|var|fn|func|class|struct)$/.test(expression)) {
        return null;
      }
      const result = await useDebugStore.getState().evaluate(expression, "hover");
      if (result.failed) {
        return null;
      }
      return { contents: [{ value: "```\n" + `${expression} = ${result.value}`.slice(0, 2000) + "\n```" }] };
    },
  });
}
