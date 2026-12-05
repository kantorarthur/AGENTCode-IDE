// Inline suggestions (ghost text): after a short pause in typing, Claude Haiku proposes the code
// that follows the cursor; Tab accepts it. Off until turned on in Settings, and stopped for the
// day once its daily limit is spent. The backend (inline.rs) refuses files that must not be sent.

import * as monaco from "monaco-editor";
import { create } from "zustand";
import { api, errorText } from "./api";
import { symbolSummary } from "./lsp";
import { useSpend } from "./spend";
import { useStore } from "../store";

const SETTINGS_KEY = "agentic-ide.inline";
const SPEND_KEY = "agentic-ide.inline-spend";
/** How long typing must pause before a suggestion is asked for. */
const PAUSE_MS = 400;
const LINES_BEFORE = 150;
const LINES_AFTER = 50;
/** The language server gets this long to list the file's symbols. */
const SYMBOLS_TIMEOUT_MS = 300;

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function loadSettings(): { enabled: boolean; dailyLimitUsd: number } {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as { enabled?: unknown; dailyLimitUsd?: unknown };
    return {
      enabled: stored.enabled === true,
      dailyLimitUsd: typeof stored.dailyLimitUsd === "number" && stored.dailyLimitUsd >= 0 ? stored.dailyLimitUsd : 1,
    };
  } catch {
    return { enabled: false, dailyLimitUsd: 1 };
  }
}

function loadSpend(): { day: string; usd: number } {
  try {
    const stored = JSON.parse(localStorage.getItem(SPEND_KEY) ?? "{}") as { day?: string; usd?: number };
    if (stored.day === today() && typeof stored.usd === "number") {
      return { day: stored.day, usd: stored.usd };
    }
  } catch {
    // A damaged entry starts the day again.
  }
  return { day: today(), usd: 0 };
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the settings last until the app closes.
  }
}

interface InlineState {
  /** Off until the user turns it on. */
  enabled: boolean;
  /** Suggestions stop for the day once this much was spent on them. */
  dailyLimitUsd: number;
  day: string;
  /** Spent on suggestions today (every session) and in this session. */
  todayUsd: number;
  sessionUsd: number;
  suggestions: number;
  /** How long the last suggestion took, end to end in the backend. */
  lastMs: number | null;
  /** The last failure (a bad key, no network), shown in Settings. */
  error: string | null;
  setEnabled: (enabled: boolean) => void;
  setDailyLimit: (usd: number) => void;
  record: (usd: number, milliseconds: number) => void;
  setError: (error: string | null) => void;
}

export const useInlineStore = create<InlineState>((set, get) => ({
  ...loadSettings(),
  ...(() => {
    const spend = loadSpend();
    return { day: spend.day, todayUsd: spend.usd };
  })(),
  sessionUsd: 0,
  suggestions: 0,
  lastMs: null,
  error: null,
  setEnabled: (enabled) => {
    save(SETTINGS_KEY, { enabled, dailyLimitUsd: get().dailyLimitUsd });
    set({ enabled, error: null });
  },
  setDailyLimit: (dailyLimitUsd) => {
    const usd = Number.isFinite(dailyLimitUsd) && dailyLimitUsd >= 0 ? dailyLimitUsd : 0;
    save(SETTINGS_KEY, { enabled: get().enabled, dailyLimitUsd: usd });
    set({ dailyLimitUsd: usd });
  },
  record: (usd, milliseconds) => {
    const day = today();
    const todayUsd = (get().day === day ? get().todayUsd : 0) + usd;
    save(SPEND_KEY, { day, usd: todayUsd });
    set((state) => ({ day, todayUsd, sessionUsd: state.sessionUsd + usd, suggestions: state.suggestions + 1, lastMs: milliseconds, error: null }));
    // Also part of what the day cost in total (the "Today" figure under the project panel).
    useSpend.getState().add(usd);
  },
  setError: (error) => set({ error }),
}));

/** True when today's spending reached the limit. */
export function overDailyLimit(): boolean {
  const state = useInlineStore.getState();
  return state.day === today() && state.todayUsd >= state.dailyLimitUsd;
}

// ---------------------------------------------------------------------------------------------
// The editor

/** What may follow the cursor on its line for an automatic suggestion: closing brackets, quotes,
 * punctuation and spaces. In the middle of code a suggestion is asked for only with Alt+\. */
const AUTOMATIC_AFTER = /^[\s)\]}>"'`;,]*$/;

/** The last suggestion: typing its first characters shows the rest without a new call. */
let last: { uri: string; line: number; lineBefore: string; text: string } | null = null;
let nextId = 1;
let limitNoticeDay = "";
let lastAlert = "";

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** The project file shown in this model: not an external header, not a language profile. */
function fileFor(model: monaco.editor.ITextModel) {
  const uri = model.uri.toString();
  return useStore.getState().openFiles.find((file) => !file.external && !file.profile && monaco.Uri.parse(file.path).toString() === uri) ?? null;
}

/** "C++23", "Python 3.12", or the editor's name for the language. */
function languageLabel(model: monaco.editor.ITextModel): string {
  const id = model.getLanguageId();
  const detected = useStore.getState().detection?.languages.find((language) => language.monaco_language === id);
  return detected ? detected.version || detected.name : id;
}

function suggestion(text: string, position: monaco.Position): monaco.languages.InlineCompletions {
  return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
}

const provider: monaco.languages.InlineCompletionsProvider = {
  provideInlineCompletions: async (model, position, context, token) => {
    const nothing = { items: [] };
    const settings = useInlineStore.getState();
    const { apiKeySet, projectRoot } = useStore.getState();
    if (!settings.enabled || !apiKeySet || !projectRoot) {
      return nothing;
    }
    const file = fileFor(model);
    if (!file || file.readOnly) {
      return nothing;
    }
    const explicit = context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit;
    const line = position.lineNumber;
    const text = model.getLineContent(line);
    const lineBefore = text.slice(0, position.column - 1);
    const restOfLine = text.slice(position.column - 1);
    if (!explicit && !AUTOMATIC_AFTER.test(restOfLine)) {
      return nothing;
    }

    // Typing what the last suggestion proposed keeps the rest of it on screen.
    const uri = model.uri.toString();
    if (last && last.uri === uri && last.line === line && lineBefore.startsWith(last.lineBefore)) {
      const typed = lineBefore.slice(last.lineBefore.length);
      if (last.text.startsWith(typed) && typed.length < last.text.length) {
        return suggestion(last.text.slice(typed.length), position);
      }
    }
    last = null;
    // No new call while the autocomplete list is open.
    if (context.selectedSuggestionInfo) {
      return nothing;
    }

    if (overDailyLimit()) {
      if (limitNoticeDay !== settings.day) {
        limitNoticeDay = settings.day;
        useStore.getState().setNotice(`Inline suggestions stopped for today: they reached the daily limit of $${settings.dailyLimitUsd.toFixed(2)} (Settings > Agents & API keys).`);
      }
      return nothing;
    }
    if (!explicit) {
      await sleep(PAUSE_MS);
      if (token.isCancellationRequested) {
        return nothing;
      }
    }

    const id = String(nextId++);
    const cancelled = token.onCancellationRequested(() => void api.inlineCancel(id).catch(() => undefined));
    try {
      const before = model.getValueInRange(new monaco.Range(Math.max(1, line - LINES_BEFORE), 1, line, 1));
      const lastLine = Math.min(model.getLineCount(), line + LINES_AFTER);
      const after = line < lastLine ? `${restOfLine}\n${model.getValueInRange(new monaco.Range(line + 1, 1, lastLine, model.getLineMaxColumn(lastLine)))}` : restOfLine;
      const symbols = await symbolSummary(model, SYMBOLS_TIMEOUT_MS);
      if (token.isCancellationRequested) {
        return nothing;
      }
      const result = await api.inlineComplete({ requestId: id, projectRoot, path: file.path, language: languageLabel(model), before, lineBefore, after, symbols });
      if (!result) {
        return nothing;
      }
      useInlineStore.getState().record(result.costUsd, result.milliseconds);
      if (token.isCancellationRequested || !result.text) {
        return nothing;
      }
      last = { uri, line, lineBefore, text: result.text };
      return suggestion(result.text, position);
    } catch (error) {
      const message = errorText(error);
      useInlineStore.getState().setError(message);
      // A wrong key fails on every pause: say it once.
      if (message !== lastAlert) {
        lastAlert = message;
        useStore.getState().setAlert(message);
      }
      return nothing;
    } finally {
      cancelled.dispose();
    }
  },
  freeInlineCompletions: () => undefined,
};

let registered = false;

/** Adds the provider to every editor language, once. */
export function startInlineSuggestions() {
  if (registered) {
    return;
  }
  registered = true;
  monaco.languages.registerInlineCompletionsProvider("*", provider);
  // Monaco cancels its own pending inline-suggestion timers on every keystroke with a "Canceled"
  // promise rejection nobody waits for. That is expected, not an error.
  window.addEventListener("unhandledrejection", (event) => {
    if (event.reason instanceof Error && event.reason.name === "Canceled") {
      event.preventDefault();
    }
  });
}
