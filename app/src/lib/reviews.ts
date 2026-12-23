// Reviews of pull requests by another agent (backend: review.rs). A review runs once, read-only, in
// the author's worktree; its notes stay with the pull request until it is merged or thrown away.
// What the user does with a note goes back to the author as a chat message.

import { useEffect } from "react";
import { create } from "zustand";
import { api, errorText, type PullRecord, type Review, type ReviewNote } from "./api";
import { skillInstructions, useStore, type AgentTab, type ChatMessage } from "../store";

/** Who reviews: one of the project's agents, or a new one just for this with a chosen model. */
export type Reviewer = { kind: "agent"; tabId: string } | { kind: "new"; provider: string; model: string };

interface Running {
  reviewer: string;
  activity: string;
}

interface ReviewState {
  reviews: Record<string, Review>;
  /** Pull requests merged, accepted or sent to GitHub, newest first (pulls.json). */
  history: PullRecord[];
  loadHistory: () => Promise<void>;
  running: Record<string, Running>;
  /** Why the last review of a pull request did not finish. */
  failures: Record<string, string>;
  load: () => Promise<void>;
  request: (tabId: string, reviewer: Reviewer) => Promise<void>;
  stop: (tabId: string) => Promise<void>;
  /** "Ask the author to fix it", "It's fine", or the user's answer to a question. */
  act: (tabId: string, note: ReviewNote, action: "fix" | "dismiss" | "answer", answer?: string) => Promise<void>;
  handleEvent: (payload: { tabId: string; kind: string; payload: unknown }) => void;
}

/** The messages of the author's pull request: those since its last changes were accepted, merged
 *  or thrown away. Agents saved before that was kept fall back on their last merge. */
export function pullMessages(tab: AgentTab): ChatMessage[] {
  const merged = useReviewStore.getState().history.find((record) => record.tabId === tab.id)?.at ?? 0;
  const since = Math.max(tab.pullSince ?? 0, merged);
  return tab.messages.filter((message) => message.role === "user" && message.at > since);
}

/** What the author was asked for this pull request, in the user's words (not a review's notes). */
export function taskOf(tab: AgentTab): string {
  const asked = pullMessages(tab).filter((message) => !message.fromReview);
  if (asked.length > 0) {
    return asked.map((message) => message.text.trim()).join("\n\n");
  }
  // Older chats: the last message sent is in `prompt`.
  return tab.messages.length === 0 ? tab.prompt : "";
}

/** For the reviewer: every message of the pull request, a review's notes included, in order. */
function taskForReview(tab: AgentTab): string {
  const messages = pullMessages(tab);
  if (messages.length <= 1) {
    return taskOf(tab);
  }
  return messages.map((message, index) => `${index + 1}. ${message.fromReview ? "(feedback from an earlier review) " : ""}${message.text.trim()}`).join("\n\n");
}

function where(note: ReviewNote): string {
  return note.file ? `${note.file}${note.line ? `, line ${note.line}` : ""}` : "";
}

export const useReviewStore = create<ReviewState>((set, get) => ({
  reviews: {},
  history: [],

  loadHistory: async () => {
    const root = useStore.getState().projectRoot;
    if (!root) {
      set({ history: [] });
      return;
    }
    try {
      set({ history: await api.pullHistory(root) });
    } catch {
      set({ history: [] });
    }
  },
  running: {},
  failures: {},

  load: async () => {
    const root = useStore.getState().projectRoot;
    if (!root) {
      set({ reviews: {}, running: {} });
      return;
    }
    try {
      const answer = await api.reviewsLoad(root);
      const reviews: Record<string, Review> = {};
      for (const review of answer.reviews) {
        reviews[review.tabId] = review;
      }
      // Reviews started in this session keep their reviewer's name and activity.
      const running: Record<string, Running> = {};
      for (const tabId of answer.running) {
        running[tabId] = get().running[tabId] ?? { reviewer: "", activity: "" };
      }
      set({ reviews, running });
    } catch {
      // Without them the board shows the pull requests unreviewed.
    }
  },

  request: async (tabId, reviewer) => {
    const main = useStore.getState();
    const author = main.tabs.find((tab) => tab.id === tabId);
    if (!main.projectRoot || !author) {
      return;
    }
    const agent = reviewer.kind === "agent" ? main.tabs.find((tab) => tab.id === reviewer.tabId) : undefined;
    if (reviewer.kind === "agent" && !agent) {
      return;
    }
    const provider = agent ? agent.provider : (reviewer as { provider: string }).provider;
    const model = agent ? agent.model : (reviewer as { model: string }).model;
    const name = agent ? agent.name : "Review agent";
    set((state) => {
      const failures = { ...state.failures };
      delete failures[tabId];
      return { running: { ...state.running, [tabId]: { reviewer: name, activity: "Starting…" } }, failures };
    });
    try {
      await api.reviewStart({
        projectRoot: main.projectRoot,
        tabId,
        author: author.name,
        task: taskForReview(author),
        reviewer: name,
        provider,
        model,
        instructions: agent ? skillInstructions(agent.skills, main.skillCatalog) : "",
        cliPath: main.settings.cliPath || null,
        codexPath: main.settings.codexPath || null,
        localServer: main.settings.localServer || null,
      });
    } catch (error) {
      set((state) => {
        const running = { ...state.running };
        delete running[tabId];
        return { running, failures: { ...state.failures, [tabId]: errorText(error) } };
      });
    }
  },

  stop: async (tabId) => {
    await api.reviewStop(tabId).catch(() => false);
  },

  act: async (tabId, note, action, answer) => {
    const main = useStore.getState();
    const author = main.tabs.find((tab) => tab.id === tabId);
    const review = get().reviews[tabId];
    if (!main.projectRoot || !author || !review) {
      return;
    }
    const status: ReviewNote["status"] = action === "dismiss" ? "dismissed" : action === "fix" ? "sent" : "answered";
    if (action === "fix") {
      const place = where(note);
      await main.sendMessage(tabId, `${review.reviewer} reviewed your changes and found this${place ? ` (${place})` : ""}:\n\n${note.text}\n\nPlease fix it.`, true);
    } else if (action === "answer" && answer?.trim()) {
      const place = where(note);
      await main.sendMessage(tabId, `${review.reviewer} asked about your changes${place ? ` (${place})` : ""}:\n\n${note.text}\n\nMy answer: ${answer.trim()}\n\nChange the code if the answer means it should be different.`, true);
    }
    await api.reviewNote(main.projectRoot, tabId, note.id, status, action === "answer" ? (answer?.trim() ?? null) : null).catch(() => undefined);
    set((state) => {
      const current = state.reviews[tabId];
      if (!current) {
        return {};
      }
      const notes = current.notes.map((candidate) => (candidate.id === note.id ? { ...candidate, status, answer: action === "answer" ? (answer?.trim() ?? null) : candidate.answer } : candidate));
      return { reviews: { ...state.reviews, [tabId]: { ...current, notes } } };
    });
  },

  handleEvent: ({ tabId, kind, payload }) => {
    if (kind === "activity") {
      set((state) => ({ running: { ...state.running, [tabId]: { reviewer: state.running[tabId]?.reviewer ?? "", activity: String(payload) } } }));
      return;
    }
    set((state) => {
      const running = { ...state.running };
      delete running[tabId];
      if (kind === "done") {
        const review = payload as Review;
        const failures = { ...state.failures };
        delete failures[tabId];
        return { running, failures, reviews: { ...state.reviews, [tabId]: { ...review, outdated: false } } };
      }
      if (kind === "failed") {
        return { running, failures: { ...state.failures, [tabId]: String(payload) } };
      }
      return { running };
    });
  },
}));

/** Keeps the history read while something shows it: also when the user comes back to the window, since
 *  what was accepted may have been committed meanwhile. */
export function useHistory(): PullRecord[] {
  const projectRoot = useStore((state) => state.projectRoot);
  const load = useReviewStore((state) => state.loadHistory);
  useEffect(() => {
    const reload = () => void load();
    reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [load, projectRoot]);
  return useReviewStore((state) => state.history);
}

/** Keeps the project's reviews read while something shows them: again whenever an agent's changes
 *  change, since a review may no longer be of them. */
export function useReviews(): void {
  const projectRoot = useStore((state) => state.projectRoot);
  const load = useReviewStore((state) => state.load);
  const changes = useStore((state) => state.tabs.map((tab) => `${tab.id}:${tab.status}:${tab.changes.length}:${tab.changes.map((change) => change.modified.length).join(",")}`).join("|"));
  useEffect(() => {
    void load();
  }, [load, projectRoot, changes]);
}

/** A pull request's review state, as the board and the detail show it. */
export type ReviewStage = "none" | "running" | "outdated" | "problems" | "looksRight";

export function reviewStage(tabId: string, state: Pick<ReviewState, "reviews" | "running">): ReviewStage {
  if (state.running[tabId]) {
    return "running";
  }
  const review = state.reviews[tabId];
  if (!review) {
    return "none";
  }
  if (review.outdated) {
    return "outdated";
  }
  return review.verdict === "problems" && review.notes.some((note) => note.kind === "problem" && note.status === "open") ? "problems" : "looksRight";
}
