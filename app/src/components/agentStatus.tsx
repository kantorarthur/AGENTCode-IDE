// How an agent is doing, as the tabs, the agents list and the status bar show it.

import type { AgentTab } from "../store";
import { Icon } from "./icons";

export const isBusy = (tab: AgentTab) => tab.status === "starting" || tab.status === "running" || tab.status === "verifying";

export interface AgentState {
  kind: "busy" | "input" | "failed" | "review" | "stopped" | "idle";
  /** The coloured label of the agents list, when there is something to say. */
  pill: { text: string; tone: "ok" | "warn" | "fail" } | null;
}

export function agentState(tab: AgentTab): AgentState {
  if (isBusy(tab)) {
    return { kind: "busy", pill: null };
  }
  if (tab.trustRequest) {
    return { kind: "input", pill: { text: "Needs input", tone: "warn" } };
  }
  if (tab.status === "failed") {
    const failing = tab.verification.filter((step) => step.status === "fail" || step.status === "missing").map((step) => step.name);
    const text =
      failing.length === 0
        ? "Failed"
        : failing.some((name) => /test/i.test(name))
          ? "Tests failed"
          : failing.some((name) => /build|compile/i.test(name))
            ? "Build failed"
            : "Checks failed";
    return { kind: "failed", pill: { text, tone: "fail" } };
  }
  if (tab.changes.length > 0) {
    return { kind: "review", pill: { text: `${tab.changes.length} file${tab.changes.length === 1 ? "" : "s"} to accept`, tone: "ok" } };
  }
  if (tab.status === "stopped") {
    return { kind: "stopped", pill: null };
  }
  return { kind: "idle", pill: null };
}

export function AgentStatusIcon({ tab, size = 15 }: { tab: AgentTab; size?: number }) {
  const state = agentState(tab);
  if (state.kind === "busy") {
    return <span className="spinner" style={{ width: size - 2, height: size - 2 }} />;
  }
  if (state.kind === "input") {
    return <Icon name="warn" size={size} className="text-warn" />;
  }
  if (state.kind === "failed") {
    return <Icon name="close" size={size} className="text-signal" />;
  }
  if (state.kind === "review") {
    return <Icon name="check" size={size} className="text-ok" />;
  }
  return <Icon name="circle" size={size - 1} className="text-faint" />;
}

/** What the agent was last asked, on one line; empty before the first message. */
export function lastTask(tab: AgentTab): string {
  for (let index = tab.messages.length - 1; index >= 0; --index) {
    const message = tab.messages[index]!;
    if (message.role === "user") {
      return (message.text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "").replace(/`/g, "");
    }
  }
  return "";
}

export function lastActivityAt(tab: AgentTab): number | null {
  return tab.messages.length > 0 ? tab.messages[tab.messages.length - 1]!.at : null;
}

/** "now", "4m", "1h", "2d", "1w". */
export function timeAgo(at: number | null, now = Date.now()): string {
  if (at === null) {
    return "";
  }
  const seconds = Math.max(0, (now - at) / 1000);
  if (seconds < 60) {
    return "now";
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h`;
  }
  if (seconds < 7 * 86400) {
    return `${Math.floor(seconds / 86400)}d`;
  }
  return `${Math.floor(seconds / (7 * 86400))}w`;
}

/** "41s", "3m 12s", "1h 4m". */
export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
