import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { DEFAULT_CLAUDE_MODEL, DEFAULT_EFFORT, type Effort } from "./model/claude.ts";

/**
 * qloop's own .env, next to its package.json (one level above src/ and dist/).
 * This is never the .env of the project qloop works in: that one stays locked.
 */
export const QLOOP_ENV_FILE = new URL("../.env", import.meta.url);

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface Config {
  /** Undefined when ANTHROPIC_API_KEY is not set. Never written anywhere. */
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

function isEffort(value: string): value is Effort {
  return (EFFORTS as readonly string[]).includes(value);
}

/** Reads configuration from environment variables. Unknown effort values fall back to the default. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const model = env.QLOOP_MODEL?.trim();
  const effort = env.QLOOP_EFFORT?.trim().toLowerCase() ?? "";
  return {
    apiKey: apiKey ? apiKey : undefined,
    model: model ? model : DEFAULT_CLAUDE_MODEL,
    effort: isEffort(effort) ? effort : DEFAULT_EFFORT,
  };
}
