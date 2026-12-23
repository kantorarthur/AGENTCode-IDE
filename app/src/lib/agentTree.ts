// The agent tree: each agent, the helpers it started (and theirs), and the review of its changes.

import type { PullRecord, Review } from "./api";
import type { Helper } from "./helpers";
import type { AgentTab } from "../store";

export interface TreeReview {
  state: "running" | "failed" | "problems" | "sent" | "fine";
  reviewer: string;
  /** What it is reading, why it failed, or what it found. */
  text: string;
  problems: number;
}

export type TreeNode = { key: string; tab: AgentTab; children: TreeNode[] } & ({ kind: "agent"; accepted: PullRecord[] } | { kind: "helper"; helper: Helper } | { kind: "review"; review: TreeReview });

/** The review shown under its author: running, failed, or of the changes it has now. */
export function treeReview(tab: AgentTab, state: { reviews: Record<string, Review>; running: Record<string, { reviewer: string; activity: string }>; failures: Record<string, string> }): TreeReview | null {
  const running = state.running[tab.id];
  if (running) {
    return { state: "running", reviewer: running.reviewer, text: running.activity, problems: 0 };
  }
  const review = state.reviews[tab.id];
  const failure = state.failures[tab.id];
  if (failure) {
    return { state: "failed", reviewer: review?.reviewer ?? "", text: failure, problems: 0 };
  }
  if (!review || review.outdated || tab.changes.length === 0) {
    return null;
  }
  const problems = review.notes.filter((note) => note.kind === "problem" && note.status === "open").length;
  // Sent to the author to fix: the review is of the changes before that.
  const sent = review.notes.some((note) => note.kind === "problem" && note.status === "sent");
  return { state: problems > 0 ? "problems" : sent ? "sent" : "fine", reviewer: review.reviewer, text: review.summary, problems };
}

export const reviewKey = (tabId: string) => `${tabId}/review`;

/** `accepted`: what was accepted from the agent and is not committed yet. */
export function agentNode(tab: AgentTab, review: TreeReview | null, accepted: PullRecord[]): TreeNode {
  const nodes = new Map<string, TreeNode>(tab.helpers.map((helper) => [helper.id, { key: `${tab.id}/${helper.id}`, tab, kind: "helper", helper, children: [] }]));
  const agent: TreeNode = { key: tab.id, tab, kind: "agent", accepted, children: [] };
  for (const helper of tab.helpers) {
    // A parent the CLI has not told of yet: shown under the agent until it has.
    (nodes.get(helper.parent ?? "") ?? agent).children.push(nodes.get(helper.id)!);
  }
  if (review) {
    agent.children.push({ key: reviewKey(tab.id), tab, kind: "review", review, children: [] });
  }
  return agent;
}

/** Everything under a node, at every level. */
export function under(node: TreeNode): TreeNode[] {
  return node.children.flatMap((child) => [child, ...under(child)]);
}

export function isRunning(node: TreeNode): boolean {
  switch (node.kind) {
    case "agent":
      return node.tab.status === "starting" || node.tab.status === "running" || node.tab.status === "verifying";
    case "helper":
      return node.helper.status === "running";
    case "review":
      return node.review.state === "running";
  }
}
