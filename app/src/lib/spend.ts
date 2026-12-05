// What agents cost today, across projects, kept on this computer. A new day starts at zero.

import { create } from "zustand";

const SPEND_KEY = "agentic-ide.spend";

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function load(): { day: string; usd: number } {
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

interface SpendState {
  day: string;
  usd: number;
  add: (usd: number) => void;
}

export const useSpend = create<SpendState>((set, get) => ({
  ...load(),
  add: (usd) => {
    if (!(usd > 0)) {
      return;
    }
    const day = today();
    const next = { day, usd: (get().day === day ? get().usd : 0) + usd };
    set(next);
    try {
      localStorage.setItem(SPEND_KEY, JSON.stringify(next));
    } catch {
      // Without storage the total lasts until the app closes.
    }
  },
}));

/** Today's total; after midnight it reads zero even before the next reply. */
export function todaySpend(state: { day: string; usd: number }): number {
  return state.day === today() ? state.usd : 0;
}
