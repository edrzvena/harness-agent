import type { ToolDefinition } from "../tools/registry.ts";

/** A tool call requested by the model. `arguments` is raw JSON text. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** Provider-neutral chat history, so the agent loop never depends on an SDK. */
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface ModelRequest {
  messages: readonly ChatMessage[];
  tools: readonly ToolDefinition[];
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  /** Prompt plus completion tokens for this request. */
  tokens: number;
}

export interface ModelClient {
  readonly provider: string;
  readonly model: string;
  /** Streams one completion. `onText` receives answer text as it arrives. */
  complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse>;
}

/**
 * - `auth`: the API key was rejected.
 * - `rate_limit`: too many requests; `retryAfterSeconds` says when to retry.
 * - `connection`: the provider could not be reached.
 * - `broken_tool_call`: the provider rejected a malformed tool call from the model.
 * - `aborted`: the user pressed Esc.
 * - `other`: anything else.
 */
export type ModelErrorKind =
  "auth" | "rate_limit" | "connection" | "broken_tool_call" | "aborted" | "other";

export class ModelError extends Error {
  override name = "ModelError";
  readonly kind: ModelErrorKind;
  readonly retryAfterSeconds: number | undefined;

  constructor(kind: ModelErrorKind, message: string, retryAfterSeconds?: number) {
    super(message);
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
