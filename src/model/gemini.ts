import {
  ApiError,
  type Content,
  FinishReason,
  type FunctionDeclaration,
  type GenerateContentResponse,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
} from "@google/genai";
import type { ToolDefinition } from "../tools/registry.ts";
import type { Effort } from "./claude.ts";
import {
  type ChatMessage,
  type ModelClient,
  ModelError,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
} from "./types.ts";

/** Default model: the newest stable Flash model, which has a free tier. Override with QLOOP_MODEL. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

/** Gemini Flash models accept low, medium and high thinking; higher efforts map to high. */
const THINKING_LEVELS: Record<Effort, ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
  xhigh: ThinkingLevel.HIGH,
  max: ThinkingLevel.HIGH,
};

const DEFAULT_RETRY_SECONDS = 10;

/** Finish reasons meaning the model or its filters declined to answer. */
const REFUSALS: ReadonlySet<string> = new Set([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
]);

/** Ids qloop makes up when Gemini returns a function call without one. */
const LOCAL_ID_PREFIX = "gemini_call_";

function toFunctionDeclaration(tool: ToolDefinition): FunctionDeclaration {
  return {
    name: tool.function.name,
    description: tool.function.description,
    parametersJsonSchema: tool.function.parameters,
  };
}

/**
 * Converts the neutral history to Gemini contents: system messages become the
 * system instruction, model turns are replayed from `raw` unchanged (they can
 * carry thought signatures), tool results become function responses named
 * after their call, and consecutive turns of the same role are merged.
 */
export function toGeminiContents(messages: readonly ChatMessage[]): {
  systemInstruction: string;
  contents: Content[];
} {
  const system: string[] = [];
  const contents: Content[] = [];
  const callNames = new Map<string, string>();

  const add = (role: "user" | "model", parts: Part[]) => {
    const last = contents.at(-1);
    if (last?.role === role) last.parts = [...(last.parts ?? []), ...parts];
    else contents.push({ role, parts });
  };

  for (const message of messages) {
    switch (message.role) {
      case "system":
        system.push(message.content);
        break;
      case "user":
        add("user", [{ text: message.content }]);
        break;
      case "assistant":
        for (const call of message.toolCalls ?? []) callNames.set(call.id, call.name);
        add("model", modelParts(message));
        break;
      case "tool": {
        const id = message.toolCallId.startsWith(LOCAL_ID_PREFIX) ? {} : { id: message.toolCallId };
        add("user", [
          {
            functionResponse: {
              ...id,
              name: callNames.get(message.toolCallId) ?? "unknown",
              response: message.isError ? { error: message.content } : { output: message.content },
            },
          },
        ]);
        break;
      }
    }
  }
  return { systemInstruction: system.join("\n\n"), contents };
}

function modelParts(message: Extract<ChatMessage, { role: "assistant" }>): Part[] {
  if (Array.isArray(message.raw)) return message.raw as Part[];
  const parts: Part[] = [];
  if (message.content.trim()) parts.push({ text: message.content });
  for (const call of message.toolCalls ?? []) {
    parts.push({ functionCall: { id: call.id, name: call.name, args: safeJson(call.arguments) } });
  }
  return parts.length > 0 ? parts : [{ text: "(no reply)" }];
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Maps SDK errors onto the situations the UI can explain. */
export function toModelError(error: unknown, signal?: AbortSignal): ModelError {
  if (error instanceof ModelError) return error;
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    return new ModelError("aborted", "stopped");
  }
  if (error instanceof ApiError) {
    // Gemini reports a bad key as a 400 whose message names the key, not as a 401.
    const badKey = /API_KEY_INVALID|API key not valid|API key expired/i.test(error.message);
    if (badKey || error.status === 401 || error.status === 403) {
      return new ModelError("auth", "Gemini rejected the key.");
    }
    if (error.status === 429) {
      return new ModelError("rate_limit", "rate limited", DEFAULT_RETRY_SECONDS);
    }
    if (error.status >= 500) {
      return new ModelError("rate_limit", "Gemini is busy", DEFAULT_RETRY_SECONDS);
    }
    if (error.status === 404) {
      return new ModelError(
        "other",
        "model not found or not available to this key. Check QLOOP_MODEL.",
      );
    }
    return new ModelError("other", error.message);
  }
  if (error instanceof TypeError) {
    return new ModelError("connection", "can't reach Gemini");
  }
  return new ModelError("other", error instanceof Error ? error.message : String(error));
}

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  effort?: Effort;
  /** Replaces the HTTP transport; used by tests to replay recorded streams. */
  fetch?: typeof fetch;
}

export class GeminiModelClient implements ModelClient {
  readonly provider = "gemini";
  readonly displayName = "Gemini";
  readonly keyVariable = "GEMINI_API_KEY";
  readonly model: string;
  readonly #effort: Effort;
  readonly #client: GoogleGenAI;

  constructor(options: GeminiOptions) {
    this.model = options.model ?? DEFAULT_GEMINI_MODEL;
    this.#effort = options.effort ?? "high";
    this.#client = new GoogleGenAI({
      apiKey: options.apiKey,
      httpOptions: {
        // Retries are handled by qloop so the user sees a countdown instead of a silent wait.
        retryOptions: { attempts: 1 },
        ...(options.fetch ? { fetch: options.fetch } : {}),
      },
    });
  }

  async complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse> {
    const { systemInstruction, contents } = toGeminiContents(request.messages);
    const parts: Part[] = [];
    let finishReason: string | undefined;
    let tokens = 0;

    try {
      const stream = await this.#client.models.generateContentStream({
        model: this.model,
        contents,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          tools: [{ functionDeclarations: request.tools.map(toFunctionDeclaration) }],
          thinkingConfig: { thinkingLevel: THINKING_LEVELS[this.#effort] },
          ...(request.signal ? { abortSignal: request.signal } : {}),
        },
      });

      for await (const chunk of stream) {
        if (chunk.promptFeedback?.blockReason) {
          throw new ModelError("refused", "Gemini declined this request");
        }
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          parts.push(part);
          if (part.text && !part.thought) onText(part.text);
        }
        if (candidate?.finishReason) finishReason = candidate.finishReason;
        tokens = usageTokens(chunk) ?? tokens;
      }
    } catch (error) {
      throw toModelError(error, request.signal);
    }

    return toResponse(parts, finishReason, tokens);
  }
}

function usageTokens(chunk: GenerateContentResponse): number | undefined {
  return chunk.usageMetadata?.totalTokenCount;
}

/** Builds the neutral response, refusing to run tools from a turn that did not finish cleanly. */
export function toResponse(
  parts: readonly Part[],
  finishReason: string | undefined,
  tokens: number,
): ModelResponse {
  if (finishReason === FinishReason.MALFORMED_FUNCTION_CALL) {
    throw new ModelError("broken_tool_call", "the model sent a broken tool call");
  }
  if (finishReason && REFUSALS.has(finishReason)) {
    throw new ModelError("refused", "Gemini declined this request");
  }

  let localIds = 0;
  const raw: Part[] = [];
  const toolCalls: ToolCall[] = [];
  for (const part of parts) {
    if (part.functionCall) {
      // A call without an id gets a local one; it is never sent back to Gemini.
      const id = part.functionCall.id || `${LOCAL_ID_PREFIX}${++localIds}`;
      toolCalls.push({
        id,
        name: part.functionCall.name ?? "",
        arguments: JSON.stringify(part.functionCall.args ?? {}),
      });
    }
    raw.push(part);
  }

  if (finishReason === FinishReason.MAX_TOKENS && toolCalls.length > 0) {
    throw new ModelError("other", "the reply was cut off before its tool call finished");
  }

  const text = parts
    .filter((part) => part.text && !part.thought)
    .map((part) => part.text)
    .join("");
  return { text, toolCalls, tokens, raw };
}
