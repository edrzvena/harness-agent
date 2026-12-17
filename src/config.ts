import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** Default Groq model. Override with QLOOP_MODEL. */
export const DEFAULT_MODEL = "openai/gpt-oss-120b";

/**
 * qloop's own .env, next to its package.json (one level above src/ and dist/).
 * This is never the .env of the project qloop works in: that one stays locked.
 */
export const QLOOP_ENV_FILE = new URL("../.env", import.meta.url);

export interface Config {
  /** Undefined when GROQ_API_KEY is not set. Never written anywhere. */
  apiKey: string | undefined;
  model: string;
}

/**
 * Loads qloop's .env into `env` if the file exists. Variables already set in
 * the shell win, so `GROQ_API_KEY=... qloop` always overrides the file.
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

/** Reads configuration from environment variables. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.GROQ_API_KEY?.trim();
  const model = env.QLOOP_MODEL?.trim();
  return {
    apiKey: apiKey ? apiKey : undefined,
    model: model ? model : DEFAULT_MODEL,
  };
}
