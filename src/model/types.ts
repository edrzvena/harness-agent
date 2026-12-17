import type { ToolDefinition } from "../tools/registry.ts";

/** A tool call requested by the model. `arguments` is raw JSON text. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Provider-neutral chat history, so the agent loop never depends on an SDK.
 *
 * An assistant message may carry `raw`: the provider's own content exactly as
 * it was returned (e.g. Claude's thinking blocks). Providers replay it
 * unchanged, because some APIs reject a conversation whose history was edited.
 */
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: "tool"; toolCallId: string; content: string; isError?: boolean };

export interface ModelRequest {
  messages: readonly ChatMessage[];
  tools: readonly ToolDefinition[];
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  /** Input plus output tokens for this request. */
  tokens: number;
  /** Provider content to store on the assistant message and replay unchanged. */
  raw?: unknown;
}

export interface ModelClient {
  /** Short lowercase name shown in the header, e.g. "claude". */
  readonly provider: string;
  /** Name used in sentences, e.g. "Claude". */
  readonly displayName: string;
  /** The environment variable that holds the API key, e.g. "ANTHROPIC_API_KEY". */
  readonly keyVariable: string;
  readonly model: string;
  /** Streams one completion. `onText` receives answer text as it arrives. */
  complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse>;
}

/**
 * - `auth`: the API key was rejected.
 * - `rate_limit`: too many requests or the provider is overloaded;
 *   `retryAfterSeconds` says when to retry.
 * - `connection`: the provider could not be reached.
 * - `broken_tool_call`: the model produced a tool call that could not be parsed.
 * - `refused`: the model declined the request.
 * - `aborted`: the user pressed Esc.
 * - `other`: anything else; the message is one sentence for the user.
 */
export type ModelErrorKind =
  "auth" | "rate_limit" | "connection" | "broken_tool_call" | "refused" | "aborted" | "other";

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
