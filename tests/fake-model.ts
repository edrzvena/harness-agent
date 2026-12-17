import type {
  ModelClient,
  ModelError,
  ModelRequest,
  ModelResponse,
  ToolCall,
} from "../src/model/types.ts";

/** One scripted model reply: either a response or an error to throw. */
export type ScriptedReply =
  | { text?: string; toolCalls?: Array<Omit<ToolCall, "id">>; tokens?: number }
  | { error: ModelError };

/**
 * A model that replays a fixed script, one reply per request, and keeps a
 * copy of every request so tests can inspect what was sent.
 */
export class FakeModel implements ModelClient {
  readonly provider = "claude";
  readonly displayName = "Claude";
  readonly keyVariable = "ANTHROPIC_API_KEY";
  readonly model = "fake-model";
  readonly requests: ModelRequest[] = [];
  #replies: ScriptedReply[];
  #callCounter = 0;

  constructor(replies: ScriptedReply[]) {
    this.#replies = [...replies];
  }

  async complete(request: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse> {
    this.requests.push({ ...request, messages: structuredClone([...request.messages]) });
    const reply = this.#replies.shift();
    if (!reply) throw new Error("FakeModel ran out of scripted replies");
    if ("error" in reply) throw reply.error;

    const text = reply.text ?? "";
    if (text) onText(text);
    return {
      text,
      toolCalls: (reply.toolCalls ?? []).map((call) => ({
        ...call,
        id: `call_${++this.#callCounter}`,
      })),
      tokens: reply.tokens ?? 0,
    };
  }
}
