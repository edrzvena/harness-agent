import { ClaudeModelClient, DEFAULT_CLAUDE_MODEL, type Effort } from "./claude.ts";
import { DEFAULT_GEMINI_MODEL, GeminiModelClient } from "./gemini.ts";
import type { ModelClient } from "./types.ts";

export type Provider = "claude" | "gemini";

export const PROVIDERS: readonly Provider[] = ["claude", "gemini"];

/** The environment variable that holds each provider's API key. */
export const KEY_VARIABLES: Record<Provider, string> = {
  claude: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
};

export const DEFAULT_MODELS: Record<Provider, string> = {
  claude: DEFAULT_CLAUDE_MODEL,
  gemini: DEFAULT_GEMINI_MODEL,
};

export interface ModelSettings {
  provider: Provider;
  apiKey: string;
  model: string;
  effort: Effort;
}

/** Creates the client for the chosen provider. */
export function createModelClient(settings: ModelSettings): ModelClient {
  const options = { apiKey: settings.apiKey, model: settings.model, effort: settings.effort };
  switch (settings.provider) {
    case "claude":
      return new ClaudeModelClient(options);
    case "gemini":
      return new GeminiModelClient(options);
  }
}
