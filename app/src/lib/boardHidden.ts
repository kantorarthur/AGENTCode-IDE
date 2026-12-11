// Cards hidden from the Tasks and pull requests board, per project. Hiding only takes a card off
// the board to make room: the backlog, the agent, its branch and the merge history are untouched.
// A card's key names its column and, for an agent, how many runs it had finished, so a hidden card
// comes back on its own when something new happens to it (it moves column or the agent runs again).

import { useMemo } from "react";
import { create } from "zustand";
import type { PullRecord } from "./api";
import type { AgentTab } from "../store";

const HIDDEN_KEY = "agentic-ide.board-hidden";
/** Keys kept per project; the oldest go first, so the list does not grow forever. */
const HIDDEN_LIMIT = 500;

export type BoardColumn = "todo" | "working" | "waiting" | "reviewed" | "merged";

export function taskCardKey(taskId: string): string {
  return `todo:${taskId}`;
}

export function agentCardKey(column: BoardColumn, tab: AgentTab): string {
  return `${column}:${tab.id}:${tab.runs}`;
}

export function mergedCardKey(record: PullRecord): string {
  return `merged:${record.tabId}:${record.at}`;
}

function loadAll(): Record<string, string[]> {
  try {
    const stored = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "{}") as unknown;
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
      return {};
    }
    const all: Record<string, string[]> = {};
    for (const [root, keys] of Object.entries(stored as Record<string, unknown>)) {
      if (Array.isArray(keys)) {
        all[root] = keys.filter((key): key is string => typeof key === "string");
      }
    }
    return all;
  } catch {
    return {};
  }
}

function saveAll(all: Record<string, string[]>) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(all));
  } catch {
    // Storage full or unavailable: the cards stay hidden until the app closes.
  }
}

interface BoardHiddenState {
  hidden: Record<string, string[]>;
  hide: (projectRoot: string, keys: string[]) => void;
  show: (projectRoot: string, keys: string[]) => void;
}

export const useBoardHidden = create<BoardHiddenState>((set, get) => ({
  hidden: loadAll(),
  hide: (projectRoot, keys) => {
    const current = get().hidden[projectRoot] ?? [];
    const next = [...current.filter((key) => !keys.includes(key)), ...keys].slice(-HIDDEN_LIMIT);
    const hidden = { ...get().hidden, [projectRoot]: next };
    saveAll(hidden);
    set({ hidden });
  },
  show: (projectRoot, keys) => {
    const current = get().hidden[projectRoot] ?? [];
    const hidden = { ...get().hidden, [projectRoot]: current.filter((key) => !keys.includes(key)) };
    saveAll(hidden);
    set({ hidden });
  },
}));

/** The hidden keys of the open project, as a set. */
export function useHiddenKeys(projectRoot: string | null): Set<string> {
  const keys = useBoardHidden((state) => (projectRoot ? state.hidden[projectRoot] : undefined));
  return useMemo(() => new Set(keys ?? []), [keys]);
}
