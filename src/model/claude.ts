import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaToolResultBlockParam,
  BetaToolUnion,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ToolDefinition } from "../tools/registry.ts";
import {
  type ChatMessage,
  type ModelClient,
  ModelError,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
} from "./types.ts";

/** Default model: the cheapest current Claude model. Override with QLOOP_MODEL. */
export const DEFAULT_CLAUDE_MODEL = "claude-haiku-5-5";

/** Reasoning effort. Override with QLOOP_EFFORT. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const DEFAULT_EFFORT: Effort = "high";

/** Streaming lets responses be long without hitting HTTP timeouts. */
const MAX_TOKENS = 64_000;
const DEFAULT_RETRY_SECONDS = 10;

/**
 * Models that accept server-side refusal fallbacks. When one of them declines,
 * the API re-runs the request on a suitable fallback model in the same call.
 */
const FALLBACK_MODELS: ReadonlySet<string> = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
  "claude-fable-5-1",
  "claude-fable-5-2",
]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Block types from a declined partial that must not be sent back or acted on. */
const DROPPED_BEFORE_FALLBACK: ReadonlySet<string> = new Set([
  "thinking",
  "redacted_thinking",
  "tool_use",
]);

function toClaudeTool(tool: ToolDefinition): BetaToolUnion {
  return {
    name: tool.function.name,
    description: tool.function.description,
    input_schema: { ...tool.function.parameters },
    // Large inputs (file contents) stream as they are generated. The server no
    // longer validates them, so every tool validates its own arguments.
    eager_input_streaming: true,
  };
}

/**
 * Converts the neutral history to Claude's format: system messages go to the
 * top-level system prompt, assistant turns are replayed from `raw` unchanged,
 * and consecutive tool results are sent together in one user message.
 */
export function toClaudeMessages(messages: readonly ChatMessage[]): {
  system: string;
  messages: BetaMessageParam[];
} {
  const system: string[] = [];
  const out: BetaMessageParam[] = [];
  let pendingResults: BetaToolResultBlockParam[] = [];

  const flushResults = () => {
    if (pendingResults.length === 0) return;
    out.push({ role: "user", content: pendingResults });
    pendingResults = [];
  };

  for (const message of messages) {
    if (message.role === "tool") {
      pendingResults.push({
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      });
      continue;
    }
    flushResults();

    switch (message.role) {
      case "system":
        system.push(message.content);
        break;
      case "user":
        out.push({ role: "user", content: message.content });
        break;
      case "assistant":
        out.push({ role: "assistant", content: assistantContent(message) });
        break;
    }
  }
  flushResults();
  return { system: system.join("\n\n"), messages: out };
}

function assistantContent(
  message: Extract<ChatMessage, { role: "assistant" }>,
): BetaContentBlockParam[] {
  if (Array.isArray(message.raw)) return message.raw as BetaContentBlockParam[];
  // History written without raw content (e.g. by another provider): rebuild it.
  const blocks: BetaContentBlockParam[] = [];
  if (message.content.trim()) blocks.push({ type: "text", text: message.content });
  for (const call of message.toolCalls ?? []) {
    blocks.push({
      type: "tool_use",
      id: call.id,
      name: call.name,
      input: safeJson(call.arguments),
    });
  }
  return blocks.length > 0 ? blocks : [{ type: "text", text: "(no reply)" }];
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/**
 * After a mid-output fallback, blocks before the last `fallback` marker belong
 * to the declined attempt: its thinking and tool calls are neither sent back
 * nor run. Text and the marker itself stay where they are.
 */
export function splitAtFallback(content: readonly BetaContentBlock[]): {
  replay: BetaContentBlock[];
  active: BetaContentBlock[];
} {
  const boundary = content.map((block) => block.type).lastIndexOf("fallback");
  if (boundary === -1) return { replay: [...content], active: [...content] };
  const before = content
    .slice(0, boundary)
    .filter((block) => !DROPPED_BEFORE_FALLBACK.has(block.type));
  const after = content.slice(boundary + 1);
  return { replay: [...before, content[boundary] as BetaContentBlock, ...after], active: after };
}

function totalTokens(message: BetaMessage): number {
  const usage = message.usage;
  return (
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    usage.output_tokens
  );
}

function retryAfter(headers: Headers | undefined): number {
  const value = Number(headers?.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : DEFAULT_RETRY_SECONDS;
}

/**
 * Maps SDK errors onto the situations the UI can explain. Most specific first:
 * in this SDK, APIUserAbortError and APIConnectionError extend APIError.
 */
export function toModelError(error: unknown): ModelError {
  if (error instanceof ModelError) return error;
  if (error instanceof Anthropic.APIUserAbortError) return new ModelError("aborted", "stopped");
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return new ModelError("auth", "Claude rejected the key.");
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ModelError("rate_limit", "rate limited", retryAfter(error.headers));
  }
  if (error instanceof Anthropic.InternalServerError) {
    // 5xx, including 529 overloaded: temporary, worth retrying after a pause.
    return new ModelError("rate_limit", "Claude is busy", retryAfter(error.headers));
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ModelError("connection", "can't reach Claude");
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ModelError(
      "other",
      "model not found or not available to this key. Check QLOOP_MODEL.",
    );
  }
  if (error instanceof Anthropic.APIError) {
    return new ModelError("other", error.message);
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new ModelError("aborted", "stopped");
  }
  // Anything else thrown while reading the stream is a tool input the SDK
  // could not parse (eager input streaming) or a dropped connection: the
  // agent re-issues the turn once.
  return new ModelError("broken_tool_call", error instanceof Error ? error.message : String(error));
}

export interface ClaudeOptions {
  apiKey: string;
  model?: string;
  effort?: Effort;
  /** Replaces the HTTP transport; used by tests to replay recorded streams. */
  fetch?: typeof fetch;
}

export class ClaudeModelClient implements ModelClient {
  readonly provider = "claude";
  readonly displayName = "Claude";
  readonly keyVariable = "ANTHROPIC_API_KEY";
  readonly model: string;
  readonly #effort: Effort;
  readonly #client: Anthropic;

  constructor(options: ClaudeOptions) {
    this.model = options.model ?? DEFAULT_CLAUDE_MODEL;
    this.#effort = options.effort ?? DEFAULT_EFFORT;
    // Retries are handled by qloop so the user sees a countdown instead of a silent wait.
    this.#client = new Anthropic({
      apiKey: options.apiKey,
      maxRetries: 0,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse> {
    const { system, messages } = toClaudeMessages(request.messages);
    const fallbacks = FALLBACK_MODELS.has(this.model);

    let message: BetaMessage;
    try {
      const stream = this.#client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: MAX_TOKENS,
          system,
          messages,
          tools: request.tools.map(toClaudeTool),
          output_config: { effort: this.#effort },
          // The system prompt, tools and history repeat on every step of the
          // loop, so caching the prefix makes later steps much cheaper.
          cache_control: { type: "ephemeral" },
          ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
        },
        request.signal ? { signal: request.signal } : {},
      );
      stream.on("text", (delta) => onText(delta));
      message = await stream.finalMessage();
    } catch (error) {
      throw toModelError(error);
    }

    return this.#toResponse(message);
  }

  #toResponse(message: BetaMessage): ModelResponse {
    const { replay, active } = splitAtFallback(message.content);
    const text = active
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    const toolCalls: ToolCall[] = active
      .filter((block) => block.type === "tool_use")
      .map((block) => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }));

    switch (message.stop_reason) {
      case "refusal":
        // A refusal can cut a tool call off mid-input: never run that turn's tools.
        throw new ModelError("refused", "Claude declined this request");
      case "max_tokens":
        if (toolCalls.length > 0) {
          throw new ModelError("other", "the reply was cut off before its tool call finished");
        }
        break;
      case "model_context_window_exceeded":
        throw new ModelError(
          "other",
          "the conversation is too long. Use /clear to start a new one",
        );
    }

    return { text, toolCalls, tokens: totalTokens(message), raw: replay };
  }
}
