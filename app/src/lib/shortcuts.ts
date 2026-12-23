// Keyboard shortcuts: the list shown in Settings, the user's changes to it, and matching key
// presses against it. A binding is a string such as "Ctrl+Shift+B" or "F12"; "Ctrl" means Cmd
// on macOS, like everywhere else in the app.
//
// Two kinds of commands:
// - "app" commands (Run, Save, Go to file…) are handled by the app before the editor sees the key,
//   so they work wherever the focus is;
// - "editor" commands (Go to definition, Rename…) belong to Monaco; their keys are given to Monaco's
//   keybinding service (see lib/monaco.ts) and work while an editor has the focus.

import { create } from "zustand";

export type ShortcutGroup = "Code navigation" | "Editing" | "AI suggestions" | "Run and build" | "Debug" | "Files and project" | "Agents";

export interface ShortcutCommand {
  id: string;
  label: string;
  group: ShortcutGroup;
  scope: "app" | "editor" | "chat";
  /** The binding before the user changes it; "" for none. */
  defaultBinding: string;
  /** Monaco's context for editor commands. */
  when?: string;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const isLinux = typeof navigator !== "undefined" && !isMac && /Linux/.test(navigator.platform);

export const SHORTCUTS: ShortcutCommand[] = [
  { id: "editor.action.revealDefinition", label: "Go to definition", group: "Code navigation", scope: "editor", defaultBinding: "F12", when: "editorTextFocus" },
  { id: "editor.action.peekDefinition", label: "Peek definition", group: "Code navigation", scope: "editor", defaultBinding: "Alt+F12", when: "editorTextFocus" },
  { id: "editor.action.goToReferences", label: "Find references", group: "Code navigation", scope: "editor", defaultBinding: "Shift+F12", when: "editorTextFocus" },
  { id: "editor.action.rename", label: "Rename symbol", group: "Code navigation", scope: "editor", defaultBinding: "F2", when: "editorTextFocus" },
  { id: "editor.action.quickOutline", label: "Go to symbol in file (outline)", group: "Code navigation", scope: "editor", defaultBinding: "Ctrl+Shift+O", when: "editorFocus" },
  { id: "editor.action.gotoLine", label: "Go to line", group: "Code navigation", scope: "editor", defaultBinding: isMac ? "Ctrl+L" : "Ctrl+G", when: "editorFocus" },
  { id: "editor.action.marker.nextInFiles", label: "Next problem", group: "Code navigation", scope: "editor", defaultBinding: "F8", when: "editorFocus" },
  { id: "editor.action.showHover", label: "Show hover (type and docs)", group: "Code navigation", scope: "editor", defaultBinding: "", when: "editorTextFocus" },
  { id: "editor.action.quickCommand", label: "All editor commands", group: "Code navigation", scope: "editor", defaultBinding: "F1", when: "editorFocus" },

  { id: "editor.action.triggerSuggest", label: "Show suggestions (autocomplete)", group: "Editing", scope: "editor", defaultBinding: isMac ? "Alt+Escape" : "Ctrl+Space", when: "editorTextFocus" },
  { id: "editor.action.triggerParameterHints", label: "Show parameter hints", group: "Editing", scope: "editor", defaultBinding: "Ctrl+Shift+Space", when: "editorTextFocus" },
  { id: "editor.action.quickFix", label: "Quick fix", group: "Editing", scope: "editor", defaultBinding: "Ctrl+.", when: "editorTextFocus" },
  { id: "editor.action.formatDocument", label: "Format document", group: "Editing", scope: "editor", defaultBinding: isLinux ? "Ctrl+Shift+I" : "Shift+Alt+F", when: "editorTextFocus" },
  { id: "editor.action.commentLine", label: "Comment or uncomment line", group: "Editing", scope: "editor", defaultBinding: "Ctrl+/", when: "editorTextFocus" },
  { id: "actions.find", label: "Find", group: "Editing", scope: "editor", defaultBinding: "Ctrl+F", when: "editorFocus" },
  { id: "editor.action.startFindReplaceAction", label: "Replace", group: "Editing", scope: "editor", defaultBinding: isMac ? "Ctrl+Alt+F" : "Ctrl+H", when: "editorFocus" },
  { id: "editor.action.addSelectionToNextFindMatch", label: "Select next occurrence", group: "Editing", scope: "editor", defaultBinding: "Ctrl+D", when: "editorFocus" },
  { id: "editor.action.moveLinesUpAction", label: "Move line up", group: "Editing", scope: "editor", defaultBinding: "Alt+Up", when: "editorTextFocus" },
  { id: "editor.action.moveLinesDownAction", label: "Move line down", group: "Editing", scope: "editor", defaultBinding: "Alt+Down", when: "editorTextFocus" },
  { id: "editor.action.copyLinesDownAction", label: "Duplicate line", group: "Editing", scope: "editor", defaultBinding: "Shift+Alt+Down", when: "editorTextFocus" },
  { id: "editor.action.deleteLines", label: "Delete line", group: "Editing", scope: "editor", defaultBinding: "Ctrl+Shift+K", when: "editorTextFocus" },

  {
    id: "editor.action.inlineSuggest.commit",
    label: "Accept the suggestion",
    group: "AI suggestions",
    scope: "editor",
    defaultBinding: "Tab",
    when: "inlineSuggestionVisible && !editorTabMovesFocus && inlineSuggestionHasIndentationLessThanTabSize && !suggestWidgetVisible && !editorHoverFocused",
  },
  { id: "editor.action.inlineSuggest.acceptNextWord", label: "Accept the next word of the suggestion", group: "AI suggestions", scope: "editor", defaultBinding: "Ctrl+Right", when: "!editorReadonly && inlineSuggestionVisible" },
  { id: "editor.action.inlineSuggest.hide", label: "Hide the suggestion", group: "AI suggestions", scope: "editor", defaultBinding: "Escape", when: "inlineSuggestionVisible" },
  { id: "editor.action.inlineSuggest.trigger", label: "Ask for a suggestion now", group: "AI suggestions", scope: "editor", defaultBinding: "Alt+\\", when: "editorTextFocus && !editorReadonly" },

  { id: "run.start", label: "Build and run without the debugger", group: "Run and build", scope: "app", defaultBinding: "Ctrl+F5" },
  { id: "run.stop", label: "Stop the program or the debugger", group: "Run and build", scope: "app", defaultBinding: "Shift+F5" },
  { id: "run.build", label: "Build only", group: "Run and build", scope: "app", defaultBinding: "Ctrl+Shift+B" },

  { id: "debug.start", label: "Start debugging, or continue", group: "Debug", scope: "app", defaultBinding: "F5" },
  { id: "debug.toggleBreakpoint", label: "Add or remove a breakpoint on the line", group: "Debug", scope: "app", defaultBinding: "F9" },
  { id: "debug.stepOver", label: "Step over", group: "Debug", scope: "app", defaultBinding: "F10" },
  { id: "debug.stepInto", label: "Step into", group: "Debug", scope: "app", defaultBinding: "F11" },
  { id: "debug.stepOut", label: "Step out", group: "Debug", scope: "app", defaultBinding: "Shift+F11" },
  { id: "debug.pause", label: "Pause", group: "Debug", scope: "app", defaultBinding: "F6" },
  { id: "debug.restart", label: "Restart debugging", group: "Debug", scope: "app", defaultBinding: "Ctrl+Shift+F5" },

  { id: "file.save", label: "Save the file", group: "Files and project", scope: "app", defaultBinding: "Ctrl+S" },
  { id: "file.quickOpen", label: "Go to file", group: "Files and project", scope: "app", defaultBinding: "Ctrl+P" },
  { id: "project.open", label: "Open a project", group: "Files and project", scope: "app", defaultBinding: "Ctrl+O" },

  { id: "agents.tree", label: "Show or hide the agent tree", group: "Agents", scope: "app", defaultBinding: "Ctrl+Shift+A" },
  { id: "chat.send", label: "Send the message to the agent", group: "Agents", scope: "chat", defaultBinding: "Ctrl+Enter" },
];

export const SHORTCUT_GROUPS: ShortcutGroup[] = ["Code navigation", "Editing", "AI suggestions", "Run and build", "Debug", "Files and project", "Agents"];

const STORAGE_KEY = "agentic-ide.shortcuts";
/** Before the store below: loading the saved keys already uses it. */
const MODIFIERS = ["Ctrl", "Shift", "Alt"] as const;

/** Keys the user changed: command id -> binding ("" removes the shortcut). */
type Overrides = Record<string, string>;

function loadOverrides(): Overrides {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    if (!stored || typeof stored !== "object") {
      return {};
    }
    const known = new Set(SHORTCUTS.map((command) => command.id));
    return Object.fromEntries(Object.entries(stored as Record<string, unknown>).filter(([id, binding]) => known.has(id) && typeof binding === "string").map(([id, binding]) => [id, normalize(binding as string)]));
  } catch {
    return {};
  }
}

function saveOverrides(overrides: Overrides) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Without storage the changes last until the app closes.
  }
}

interface ShortcutState {
  overrides: Overrides;
  /** A shortcut field in Settings is waiting for keys: no command runs meanwhile. */
  recording: boolean;
  setRecording: (recording: boolean) => void;
  /** Gives `binding` to the command. Another command that had it loses it; its id is returned. */
  assign: (id: string, binding: string) => string | null;
  reset: (id: string) => void;
  resetAll: () => void;
}

export const useShortcuts = create<ShortcutState>((set, get) => ({
  overrides: loadOverrides(),
  recording: false,
  setRecording: (recording) => set({ recording }),
  assign: (id, binding) => {
    const key = normalize(binding);
    const overrides = { ...get().overrides };
    const taken = key ? SHORTCUTS.find((command) => command.id !== id && bindingIn(overrides, command.id) === key) : undefined;
    if (taken) {
      overrides[taken.id] = "";
    }
    overrides[id] = key;
    for (const command of SHORTCUTS) {
      // Back to the default: nothing to remember.
      if (overrides[command.id] === command.defaultBinding) {
        delete overrides[command.id];
      }
    }
    saveOverrides(overrides);
    set({ overrides });
    return taken?.id ?? null;
  },
  reset: (id) => {
    const overrides = { ...get().overrides };
    delete overrides[id];
    // The default may be in use by another command now: that one gives it up.
    const key = SHORTCUTS.find((command) => command.id === id)?.defaultBinding ?? "";
    const taken = key ? SHORTCUTS.find((command) => command.id !== id && bindingIn(overrides, command.id) === key) : undefined;
    if (taken) {
      overrides[taken.id] = "";
    }
    saveOverrides(overrides);
    set({ overrides });
  },
  resetAll: () => {
    saveOverrides({});
    set({ overrides: {} });
  },
}));

function bindingIn(overrides: Overrides, id: string): string {
  return overrides[id] ?? SHORTCUTS.find((command) => command.id === id)?.defaultBinding ?? "";
}

/** The command's current binding, "" when it has none. */
export function bindingOf(id: string): string {
  return bindingIn(useShortcuts.getState().overrides, id);
}

/** The binding as the user reads it: "Ctrl+Shift+B" (Cmd on macOS). */
export function displayBinding(binding: string): string {
  return isMac ? binding.replace(/\bCtrl\b/g, "Cmd") : binding;
}

/** "Build (Ctrl+Shift+B)", or just "Build" when the command has no shortcut. Redraws on changes. */
export function useShortcutLabel(id: string, text: string): string {
  const binding = useShortcuts((state) => bindingIn(state.overrides, id));
  return binding ? `${text} (${displayBinding(binding)})` : text;
}

/** The command's binding for display, "" when it has none. Redraws on changes. */
export function useBinding(id: string): string {
  return displayBinding(useShortcuts((state) => bindingIn(state.overrides, id)));
}

// ---------------------------------------------------------------------------------------------
// Keys

/** Physical key (KeyboardEvent.code) -> its name in a binding. Same names as Monaco's key codes. */
const CODE_NAMES: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Slash: "/",
  Period: ".",
  Comma: ",",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
};

function keyName(event: Pick<KeyboardEvent, "code" | "key">): string | null {
  const code = event.code;
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^F([1-9]|1[0-9])$/.test(code)) {
    return code;
  }
  if (code in CODE_NAMES) {
    return CODE_NAMES[code] ?? null;
  }
  // Without a code (some synthetic events), fall back to the key itself.
  if (!code && /^F([1-9]|1[0-9])$/.test(event.key)) {
    return event.key;
  }
  if (!code && event.key.length === 1) {
    return event.key.toUpperCase();
  }
  return null;
}

/** The binding a key press makes, or null for a modifier on its own. */
export function bindingFromEvent(event: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): string | null {
  const key = keyName(event);
  if (!key) {
    return null;
  }
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) {
    parts.push("Ctrl");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  parts.push(key);
  return parts.join("+");
}

/** Same binding, modifiers in a fixed order: "Shift+Ctrl+b" -> "Ctrl+Shift+B". */
export function normalize(binding: string): string {
  if (!binding.trim()) {
    return "";
  }
  const parts = binding.split("+").map((part) => part.trim());
  // "Ctrl++" is Ctrl and the plus key, which has no name of its own here.
  const key = parts.pop() ?? "";
  const modifiers = MODIFIERS.filter((modifier) => parts.some((part) => part.toLowerCase() === modifier.toLowerCase() || (modifier === "Ctrl" && /^(cmd|meta)$/i.test(part))));
  const name = key.length === 1 ? key.toUpperCase() : key;
  return [...modifiers, name].join("+");
}

/** Does the key press trigger the command? */
export function matches(event: KeyboardEvent, id: string): boolean {
  const binding = bindingOf(id);
  return binding !== "" && bindingFromEvent(event) === binding;
}

/** Why the binding cannot be used, or null when it can. */
export function bindingProblem(binding: string): string | null {
  const parts = binding.split("+");
  const key = parts[parts.length - 1] ?? "";
  const hasCtrlOrAlt = parts.includes("Ctrl") || parts.includes("Alt");
  if (key === "Escape" && parts.length === 1) {
    return "Escape closes dialogs and menus. Add Ctrl or Alt.";
  }
  const typed = key.length === 1 || ["Space", "Enter", "Tab", "Backspace", "Delete", "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown"].includes(key);
  if (typed && !hasCtrlOrAlt) {
    return `${binding} on its own is needed for typing. Add Ctrl or Alt.`;
  }
  return null;
}

/** Commands of one kind, with their current binding. */
export function commandsOf(scope: ShortcutCommand["scope"]): ShortcutCommand[] {
  return SHORTCUTS.filter((command) => command.scope === scope);
}

export function commandById(id: string): ShortcutCommand | undefined {
  return SHORTCUTS.find((command) => command.id === id);
}
