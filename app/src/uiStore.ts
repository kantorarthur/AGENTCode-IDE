// State of the window layout that is not about the project: which side panels are open and how
// wide, the file filter, the full-diff view, open dialogs and the list of past notifications.

import { create } from "zustand";

const LAYOUT_KEY = "agentic-ide.layout";
export const PROJECT_PANEL_WIDTH = 390;
export const AGENTS_PANEL_WIDTH = 450;
/** The icon bars on the window's edges: this wide by default, wider when dragged (the icons keep their size). */
export const RAIL_WIDTH = 46;
export const RAIL_MAXIMUM = 360;

interface Layout {
  projectPanel: number;
  agentsPanel: number;
  projectOpen: boolean;
  agentsOpen: boolean;
  leftRail: number;
  rightRail: number;
}

/** On a smaller window the side panels start narrower, so the chat keeps its room. */
export function defaultWidths(): { projectPanel: number; agentsPanel: number } {
  const width = typeof window === "undefined" ? 1920 : window.innerWidth;
  return {
    projectPanel: Math.round(Math.min(PROJECT_PANEL_WIDTH, Math.max(280, width * 0.2))),
    agentsPanel: Math.round(Math.min(AGENTS_PANEL_WIDTH, Math.max(320, width * 0.235))),
  };
}

function railWidth(stored: unknown): number {
  return typeof stored === "number" ? Math.min(RAIL_MAXIMUM, Math.max(RAIL_WIDTH, stored)) : RAIL_WIDTH;
}

function loadLayout(): Layout {
  const fallback: Layout = { ...defaultWidths(), projectOpen: true, agentsOpen: true, leftRail: RAIL_WIDTH, rightRail: RAIL_WIDTH };
  try {
    const stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>;
    return {
      projectPanel: typeof stored.projectPanel === "number" ? stored.projectPanel : fallback.projectPanel,
      agentsPanel: typeof stored.agentsPanel === "number" ? stored.agentsPanel : fallback.agentsPanel,
      projectOpen: stored.projectOpen !== false,
      agentsOpen: stored.agentsOpen !== false,
      leftRail: railWidth(stored.leftRail),
      rightRail: railWidth(stored.rightRail),
    };
  } catch {
    return fallback;
  }
}

export interface LoggedNotice {
  text: string;
  kind: "notice" | "error";
  at: number;
}

interface UiState {
  layout: Layout;
  setLayout: (change: Partial<Layout>) => void;

  /** Text typed in the project panel's filter; the tree shows matching files only. */
  fileFilter: string;
  filterOpen: boolean;
  /** Only the files the selected agent changed. */
  changedOnly: boolean;
  setFileFilter: (text: string) => void;
  setFilterOpen: (open: boolean) => void;
  setChangedOnly: (on: boolean) => void;

  /** The full diff of one agent's changes, shown in place of its chat. */
  diffView: { tabId: string; path: string | null } | null;
  setDiffView: (view: { tabId: string; path: string | null } | null) => void;

  /** A tab is being dragged: the editor groups show where it can be dropped. */
  draggingPane: boolean;
  setDraggingPane: (dragging: boolean) => void;

  /** The agent tree, in place of the editor and the side panels. */
  agentTree: boolean;
  setAgentTree: (open: boolean) => void;
  /** Agents and helpers folded in it, by node key. */
  foldedAgents: string[];
  setAgentFolded: (key: string, folded: boolean) => void;

  deployOpen: boolean;
  setDeployOpen: (open: boolean) => void;
  /** Tasks and pull requests, in place of the editor and the side panels; `pull` is the pull
   *  request open in it (an agent's tab id), or null for the board. */
  pulls: { pull: string | null } | null;
  setPulls: (pulls: { pull: string | null } | null) => void;
  /** "new" opens the skill editor on an empty skill. */
  newSkillOpen: boolean;
  setNewSkillOpen: (open: boolean) => void;
  quickOpen: boolean;
  setQuickOpen: (open: boolean) => void;

  notices: LoggedNotice[];
  unreadNotices: number;
  logNotice: (notice: LoggedNotice) => void;
  markNoticesRead: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  layout: loadLayout(),
  setLayout: (change) =>
    set((state) => {
      const layout = { ...state.layout, ...change };
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
      } catch {
        // Without storage the layout is just not remembered.
      }
      return { layout };
    }),

  fileFilter: "",
  filterOpen: false,
  changedOnly: false,
  setFileFilter: (fileFilter) => set({ fileFilter }),
  setFilterOpen: (filterOpen) => set((state) => ({ filterOpen, fileFilter: filterOpen ? state.fileFilter : "", layout: filterOpen ? { ...state.layout, projectOpen: true } : state.layout })),
  setChangedOnly: (changedOnly) => set((state) => ({ changedOnly, layout: changedOnly ? { ...state.layout, projectOpen: true } : state.layout })),

  diffView: null,
  setDiffView: (diffView) => set({ diffView }),

  draggingPane: false,
  setDraggingPane: (draggingPane) => set({ draggingPane }),

  agentTree: false,
  setAgentTree: (agentTree) => set(agentTree ? { agentTree, pulls: null } : { agentTree }),
  foldedAgents: [],
  setAgentFolded: (key, folded) => set((state) => ({ foldedAgents: folded ? [...state.foldedAgents.filter((other) => other !== key), key] : state.foldedAgents.filter((other) => other !== key) })),

  deployOpen: false,
  setDeployOpen: (deployOpen) => set({ deployOpen }),
  pulls: null,
  setPulls: (pulls) => set(pulls ? { pulls, agentTree: false } : { pulls }),
  newSkillOpen: false,
  setNewSkillOpen: (newSkillOpen) => set({ newSkillOpen }),
  quickOpen: false,
  setQuickOpen: (quickOpen) => set({ quickOpen }),

  notices: [],
  unreadNotices: 0,
  logNotice: (notice) => set((state) => ({ notices: [notice, ...state.notices].slice(0, 50), unreadNotices: state.unreadNotices + 1 })),
  markNoticesRead: () => set({ unreadNotices: 0 }),
}));

/** The editor on screen, for the commands of the side rail (outline). Not state: nothing redraws on it. */
export const activeEditor: {
  current: { focus: () => void; trigger: (source: string, handlerId: string, payload: unknown) => void; getPosition: () => { lineNumber: number } | null } | null;
} = { current: null };
