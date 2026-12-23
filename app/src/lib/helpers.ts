// Helpers: the sub-agents an agent starts for part of its work (backend: helpers.rs). They belong
// to the agent's last message: the next message starts with none.

export type HelperStatus = "running" | "done" | "failed" | "stopped";

/** What changed about one helper ("helper" events); what is missing did not. */
export interface HelperUpdate {
  id: string;
  parent?: string;
  name?: string;
  task?: string;
  prompt?: string;
  model?: string;
  status?: HelperStatus;
  step?: string;
  tokens?: number;
  startedAt?: number;
  endedAt?: number;
  answer?: string;
}

export interface Helper {
  id: string;
  /** The helper that started it; null when the agent did. */
  parent: string | null;
  /** Its kind, or what the agent called it; empty when the CLI does not say. */
  name: string;
  task: string;
  prompt: string;
  model: string;
  status: HelperStatus;
  steps: string[];
  /** Tokens read and written. No CLI says what one helper cost: the agent's cost covers them. */
  tokens: number;
  startedAt: number;
  endedAt: number | null;
  answer: string;
}

const STEPS_KEPT = 100;

export function applyHelper(helpers: Helper[], update: HelperUpdate): Helper[] {
  const known = helpers.find((helper) => helper.id === update.id);
  const before: Helper = known ?? { id: update.id, parent: null, name: "", task: "", prompt: "", model: "", status: "running", steps: [], tokens: 0, startedAt: Date.now(), endedAt: null, answer: "" };
  const { step, ...fields } = update;
  const after: Helper = { ...before, ...fields };
  if (update.status === "running") {
    // Also when it is given more to do after it finished.
    after.endedAt = null;
  } else if (update.status && before.endedAt !== null) {
    // Its end can be told twice; the first time is when it ended.
    after.endedAt = before.endedAt;
  }
  if (step && step !== before.steps.at(-1)) {
    after.steps = [...before.steps.slice(1 - STEPS_KEPT), step];
  }
  return known ? helpers.map((helper) => (helper.id === update.id ? after : helper)) : [...helpers, after];
}

/** The agent's run is over: a helper still running was stopped with it. */
export function endHelpers(helpers: Helper[]): Helper[] {
  return helpers.some((helper) => helper.status === "running")
    ? helpers.map((helper) => (helper.status === "running" ? { ...helper, status: "stopped" as const, endedAt: Date.now() } : helper))
    : helpers;
}

/** What a helper is called where only one line fits. */
export function helperTitle(helper: Helper): string {
  return helper.task || helper.name || "Helper";
}
