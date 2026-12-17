/** Default Groq model. Override with QLOOP_MODEL. */
export const DEFAULT_MODEL = "openai/gpt-oss-120b";

export interface Config {
  /** Undefined when GROQ_API_KEY is not set. Never written anywhere. */
  apiKey: string | undefined;
  model: string;
}

/** Reads configuration from environment variables only. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.GROQ_API_KEY?.trim();
  const model = env.QLOOP_MODEL?.trim();
  return {
    apiKey: apiKey ? apiKey : undefined,
    model: model ? model : DEFAULT_MODEL,
  };
}
