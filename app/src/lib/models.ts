export const ANTHROPIC_PROVIDER = "anthropic";
export const CHATGPT_PROVIDER = "openai-chatgpt";
/** Open-source models on a server the user runs (Ollama, LM Studio...), run through Codex. */
export const LOCAL_PROVIDER = "local";

/** Where an agent's model runs and how it is paid for, in a few words. */
export function providerLabel(provider: string): string {
  return provider === CHATGPT_PROVIDER ? "ChatGPT plan" : provider === LOCAL_PROVIDER ? "Open source" : "Anthropic API";
}

/** Whether an agent's error says its model server runs the model with too short a context:
 *  Ollama's "exceeds the available context size", LM Studio's "context length of only". */
export function contextTooShort(text: string): boolean {
  return /exceeds the available context size|context length of only|greater than the context length/i.test(text);
}

/** The model's size in billions of parameters, read from its name ("qwen3.5:4b", "gpt-oss-20b"),
 *  or null when the name does not say. */
export function modelBillions(name: string): number | null {
  const found = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z0-9])/i.exec(name);
  return found ? Number(found[1]) : null;
}

/** Open-source models this small write code well enough but often get stuck using an agent's tools. */
export function smallModel(option: { id: string; provider: string }): boolean {
  const billions = option.provider === LOCAL_PROVIDER ? modelBillions(option.id) : null;
  return billions !== null && billions < 8;
}

/** Why an agent seems stuck in its current task, from its steps: several commands that failed,
 *  or the last three in a row. Null while it is doing fine. */
export function stuckReason(activity: string[]): string | null {
  const failed = activity.filter((line) => line.startsWith("failed")).length;
  const outcomes: boolean[] = [];
  for (const line of activity) {
    if (line.startsWith("failed") && outcomes.length > 0) {
      outcomes[outcomes.length - 1] = false;
    } else if (line.startsWith("$ ") || line.startsWith("Bash ")) {
      outcomes.push(true);
    }
  }
  const lastThreeFailed = outcomes.length >= 3 && outcomes.slice(-3).every((ok) => !ok);
  if (failed >= 5) {
    return `${failed} of its commands failed in this task`;
  }
  if (lastThreeFailed) {
    return "its last three commands failed";
  }
  return null;
}

/** Model servers with a known address; any other server that answers OpenAI's Responses API works too. */
export const LOCAL_SERVERS = [
  { name: "Ollama", url: "http://localhost:11434/v1" },
  { name: "LM Studio", url: "http://localhost:1234/v1" },
];

export interface ModelOption {
  id: string;
  label: string;
  provider: string;
}

// Prices for these live in the C++ core (pricing.hpp) and can be overridden at runtime.
export const ANTHROPIC_MODELS: ModelOption[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5", provider: ANTHROPIC_PROVIDER },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", provider: ANTHROPIC_PROVIDER },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", provider: ANTHROPIC_PROVIDER },
];

export const ANTHROPIC_DRY_RUN_MODEL = "claude-haiku-5-5";

export function formatUsd(value: number): string {
  if (value === 0) {
    return "$0.00";
  }
  if (value < 0.01) {
    return `$${value.toFixed(3)}`;
  }
  return `$${value.toFixed(2)}`;
}

export function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  return String(value);
}
