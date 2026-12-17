import Groq from "groq-sdk";
import type {
  ChatCompletionChunk,
  ChatCompletionMessageParam,
} from "groq-sdk/resources/chat/completions";
import {
  type ChatMessage,
  type ModelClient,
  ModelError,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
} from "./types.ts";

const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 10;

function toGroqMessage(message: ChatMessage): ChatCompletionMessageParam {
  switch (message.role) {
    case "system":
    case "user":
      return { role: message.role, content: message.content };
    case "assistant":
      return message.toolCalls && message.toolCalls.length > 0
        ? {
            role: "assistant",
            content: message.content,
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          }
        : { role: "assistant", content: message.content };
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  }
}

/** Collects streamed tool-call fragments, which arrive split by index. */
class ToolCallAccumulator {
  readonly #calls = new Map<number, ToolCall>();

  add(deltas: ChatCompletionChunk.Choice.Delta["tool_calls"]): void {
    for (const delta of deltas ?? []) {
      const call = this.#calls.get(delta.index) ?? { id: "", name: "", arguments: "" };
      if (delta.id) call.id = delta.id;
      if (delta.function?.name) call.name += delta.function.name;
      if (delta.function?.arguments) call.arguments += delta.function.arguments;
      this.#calls.set(delta.index, call);
    }
  }

  result(): ToolCall[] {
    return [...this.#calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({ ...call, id: call.id || `call_${index}` }));
  }
}

function retryAfter(headers: Headers | undefined): number {
  const value = Number(headers?.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : DEFAULT_RATE_LIMIT_WAIT_SECONDS;
}

function isToolUseFailure(error: InstanceType<typeof Groq.APIError>): boolean {
  const body = error.error as { code?: string; error?: { code?: string } } | undefined;
  const code = body?.code ?? body?.error?.code;
  return code === "tool_use_failed" || error.message.includes("tool_use_failed");
}

/** Maps SDK errors onto the small set of situations the UI knows how to explain. */
export function toModelError(error: unknown): ModelError {
  if (error instanceof ModelError) return error;
  if (error instanceof Groq.APIUserAbortError) return new ModelError("aborted", "stopped");
  if (error instanceof Groq.AuthenticationError || error instanceof Groq.PermissionDeniedError) {
    return new ModelError("auth", "Groq rejected the key.");
  }
  if (error instanceof Groq.RateLimitError) {
    return new ModelError("rate_limit", "rate limited", retryAfter(error.headers));
  }
  if (error instanceof Groq.APIConnectionError) {
    return new ModelError("connection", "can't reach Groq");
  }
  if (error instanceof Groq.APIError && error.status === 400 && isToolUseFailure(error)) {
    return new ModelError("broken_tool_call", "the model sent a broken tool call");
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new ModelError("aborted", "stopped");
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ModelError("other", message);
}

export class GroqModelClient implements ModelClient {
  readonly provider = "groq";
  readonly model: string;
  readonly #client: Groq;

  constructor(apiKey: string, model: string) {
    this.model = model;
    // Retries are handled by qloop so the user sees a countdown instead of a silent wait.
    this.#client = new Groq({ apiKey, maxRetries: 0 });
  }

  async complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse> {
    try {
      const stream = await this.#client.chat.completions.create(
        {
          model: this.model,
          messages: request.messages.map(toGroqMessage),
          tools: request.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.function.name,
              description: tool.function.description,
              parameters: { ...tool.function.parameters },
            },
          })),
          tool_choice: "auto",
          stream: true,
        },
        request.signal ? { signal: request.signal } : {},
      );

      let text = "";
      let tokens = 0;
      const toolCalls = new ToolCallAccumulator();

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        const delta = choice?.delta;
        if (delta?.content) {
          text += delta.content;
          onText(delta.content);
        }
        toolCalls.add(delta?.tool_calls);
        const usage = chunk.x_groq?.usage;
        if (usage) tokens = usage.total_tokens;
      }

      return { text, toolCalls: toolCalls.result(), tokens };
    } catch (error) {
      throw toModelError(error);
    }
  }
}
