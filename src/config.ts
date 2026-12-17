import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { DEFAULT_EFFORT, type Effort } from "./model/claude.ts";
import { DEFAULT_MODELS, KEY_VARIABLES, PROVIDERS, type Provider } from "./model/create.ts";

/**
 * qloop's own .env, next to its package.json (one level above src/ and dist/).
 * This is never the .env of the project qloop works in: that one stays locked.
 */
export const QLOOP_ENV_FILE = new URL("../.env", import.meta.url);

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface Config {
  provider: Provider;
  /** Undefined when the provider's key is not set. Never written anywhere. */
  apiKey: string | undefined;
  model: string;
  effort: Effort;
}

/**
 * Loads qloop's .env into `env` if the file exists. Variables already set in
 * the shell win, so `ANTHROPIC_API_KEY=... qloop` always overrides the file.
 */
export function loadEnvFile(
  file: URL | string = QLOOP_ENV_FILE,
  env: NodeJS.ProcessEnv = process.env,
): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return; // no .env: configuration comes from the shell only
  }
  for (const [key, value] of Object.entries(parseEnv(text))) {
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
}

const value = (env: NodeJS.ProcessEnv, key: string) => env[key]?.trim() || undefined;

/**
 * Picks the provider: QLOOP_PROVIDER when set, otherwise the first provider
 * whose key is present (Claude, then Gemini), otherwise Claude.
 */
function chooseProvider(env: NodeJS.ProcessEnv): Provider {
  const requested = value(env, "QLOOP_PROVIDER")?.toLowerCase();
  if (requested && (PROVIDERS as readonly string[]).includes(requested)) {
    return requested as Provider;
  }
  return PROVIDERS.find((provider) => value(env, KEY_VARIABLES[provider])) ?? "claude";
}

/** Reads configuration from environment variables. Unknown effort values fall back to the default. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const provider = chooseProvider(env);
  const effort = value(env, "QLOOP_EFFORT")?.toLowerCase() ?? "";
  return {
    provider,
    apiKey: value(env, KEY_VARIABLES[provider]),
    model: value(env, "QLOOP_MODEL") ?? DEFAULT_MODELS[provider],
    effort: (EFFORTS as readonly string[]).includes(effort) ? (effort as Effort) : DEFAULT_EFFORT,
  };
}

/** One sentence telling the user which key to set. */
export function missingKeyMessage(config: Config, env: NodeJS.ProcessEnv = process.env): string {
  const where = "in qloop's .env or your shell, then run qloop again.";
  if (value(env, "QLOOP_PROVIDER")) {
    return `qloop needs an API key for ${config.provider}. Set ${KEY_VARIABLES[config.provider]} ${where}`;
  }
  return `qloop needs an API key. Set ANTHROPIC_API_KEY (Claude) or GEMINI_API_KEY (Gemini) ${where}`;
}
