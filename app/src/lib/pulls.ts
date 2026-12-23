// Pull requests: what an agent changed since its last accepted state, and what the user decides
// about it. The chat, the agent tree and the board all decide through here, so the agent, its task
// in the backlog and the history say the same thing wherever you look.

import { useState } from "react";
import { api, errorText, type PullRecord } from "./api";
import { taskOf, useReviewStore } from "./reviews";
import { useTaskStore, withoutTaskId } from "./tasks";
import { useStore, type AgentTab } from "../store";

const BUSY = new Set(["starting", "running", "verifying"]);

/** The pull request's title: the first line of what the agent was asked. */
export function pullTitle(tab: AgentTab): string {
  const first = taskOf(tab).split("\n").find((part) => part.trim())?.trim() ?? "";
  // A Backlog.md task given to the agent: its title (the id is on the card).
  const line = withoutTaskId(first);
  if (!line) {
    return `Changes by ${tab.name}`;
  }
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line;
}

/** Why the agent's last run failed, when it did: it could not start (a model server that is not
 *  running, a missing key), or it stopped with an error. Null when it worked or is still working. */
export function lastError(tab: AgentTab): string | null {
  if (BUSY.has(tab.status)) {
    return null;
  }
  const last = [...tab.messages].reverse().find((message) => message.role === "agent");
  if (tab.status === "failed") {
    return (tab.error || last?.text || "The agent stopped with an error.").trim();
  }
  return last?.failed ? last.text.trim() : null;
}

/** An agent given a task that ended without a pull request: the run failed, or it changed no file.
 *  It stays in sight until the user decides, so a task never just disappears. */
export function endedWithoutPull(tab: AgentTab): boolean {
  return tab.taskId !== null && !BUSY.has(tab.status) && tab.changes.length === 0;
}

/** What the agent says it did: the result of the run that just ended, or its last answer in the chat. */
export function pullSummary(tab: AgentTab): string {
  return (tab.resultText.trim() || [...tab.messages].reverse().find((message) => message.role === "agent" && !message.failed)?.text || "").trim();
}

/** Changes accepted into the project's files that the user has not committed: they can still be merged. */
export function acceptedNotCommitted(tabId: string, history: PullRecord[]): PullRecord[] {
  return history.filter((record) => record.tabId === tabId && record.outcome === "accepted" && record.uncommitted);
}

const findTab = (tabId: string) => useStore.getState().tabs.find((tab) => tab.id === tabId);

/** Copies an agent's changes into the project's files; its task is done. Returns the files the user
 *  changed too, in which case nothing happened. */
export async function acceptChanges(tabId: string, force: boolean): Promise<string[]> {
  const tab = findTab(tabId);
  if (!tab) {
    return [];
  }
  const files = tab.changes.map((change) => change.path);
  const conflicts = await useStore.getState().acceptTab(tabId, pullTitle(tab), force);
  if (conflicts.length === 0) {
    await useTaskStore.getState().accepted(tabId, files);
    await useReviewStore.getState().loadHistory();
  }
  return conflicts;
}

/** Merges an agent's changes into the project's branch; its task is done. Returns what happened, to
 *  tell the user, and throws git's reason when nothing did. */
export async function mergeChanges(tabId: string, title: string, push: boolean): Promise<string> {
  const { record, pushError } = await useStore.getState().mergePull(tabId, title, push);
  await useTaskStore.getState().merged(tabId, record);
  await useReviewStore.getState().loadHistory();
  return pushError ? `Merged into ${record.target} (${record.commit}), but not pushed: ${pushError}` : `Merged into ${record.target} (${record.commit})${record.pushed ? " and pushed" : ""}.`;
}

/** Pushes the agent's branch and opens a pull request for it on GitHub. */
export async function openOnGithub(tabId: string, title: string): Promise<string> {
  const tab = findTab(tabId);
  const record = await useStore.getState().openPullOnGithub(tabId, title, tab ? pullSummary(tab) : "");
  await useTaskStore.getState().merged(tabId, record);
  await useReviewStore.getState().loadHistory();
  if (record.url) {
    await api.openGithubPage(record.url).catch(() => undefined);
  }
  return record.url ? `Pushed ${record.branch}; the pull request opened in your browser.` : `Pushed ${record.branch} to origin.`;
}

/** Throws away what an agent changed; its task waits again. */
export async function discardChanges(tabId: string): Promise<void> {
  if (await useStore.getState().resetChanges(tabId)) {
    await useTaskStore.getState().released(tabId);
  }
}

/** Accepting from a button: while it runs, and the files the user changed too, to ask about. */
export function useAccept(tabId: string) {
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [accepting, setAccepting] = useState(false);
  const accept = async (force: boolean) => {
    setAccepting(true);
    try {
      setConflicts(await acceptChanges(tabId, force));
    } catch (error) {
      useStore.getState().setAlert(errorText(error));
    } finally {
      setAccepting(false);
    }
  };
  return { accept, accepting, conflicts, cancel: () => setConflicts([]) };
}
