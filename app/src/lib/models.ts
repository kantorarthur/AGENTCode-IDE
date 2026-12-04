export const ANTHROPIC_PROVIDER = "anthropic";
export const CHATGPT_PROVIDER = "openai-chatgpt";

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
