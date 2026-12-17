import { describe, expect, it } from "vitest";
import { GeminiModelClient, toGeminiContents } from "../../src/model/gemini.ts";
import type { ChatMessage, ModelRequest } from "../../src/model/types.ts";
import { createDefaultRegistry } from "../../src/tools/registry.ts";

/** Builds a streamed generateContent response (server-sent events). */
function sse(chunks: object[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const chunk = (parts: object[], finishReason?: string, totalTokenCount?: number) => ({
  candidates: [{ content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}) }],
  ...(totalTokenCount ? { usageMetadata: { totalTokenCount } } : {}),
});

interface Captured {
  url: string;
  body: Record<string, unknown>;
}

function clientWith(response: () => Response, captured: Captured[] = []) {
  const fakeFetch = (async (url: unknown, init?: RequestInit) => {
    captured.push({
      url: String(url instanceof Request ? url.url : url),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return response();
  }) as typeof fetch;
  return new GeminiModelClient({ apiKey: "test-key", effort: "high", fetch: fakeFetch });
}

const request = (messages: ChatMessage[]): ModelRequest => ({
  messages,
  tools: createDefaultRegistry().definitions(),
});

describe("GeminiModelClient", () => {
  it("streams text and returns function calls, keeping thought signatures for replay", async () => {
    const captured: Captured[] = [];
    const client = clientWith(
      () =>
        sse([
          chunk([{ text: "Let me " }]),
          chunk([{ text: "look." }]),
          chunk(
            [
              {
                functionCall: { id: "fc_1", name: "read_file", args: { path: "src/app.ts" } },
                thoughtSignature: "sig-abc",
              },
            ],
            "STOP",
            1234,
          ),
        ]),
      captured,
    );
    const streamed: string[] = [];

    const response = await client.complete(
      request([
        { role: "system", content: "be brief" },
        { role: "user", content: "what is in app.ts?" },
      ]),
      (delta) => streamed.push(delta),
    );

    expect(streamed.join("")).toBe("Let me look.");
    expect(response.text).toBe("Let me look.");
    expect(response.toolCalls).toEqual([
      { id: "fc_1", name: "read_file", arguments: '{"path":"src/app.ts"}' },
    ]);
    expect(response.tokens).toBe(1234);
    expect(JSON.stringify(response.raw)).toContain("sig-abc");

    const { url, body } = captured[0] as Captured;
    expect(url).toContain("models/gemini-3.8-flash:streamGenerateContent");
    expect(JSON.stringify(body)).toContain("be brief");
    expect(JSON.stringify(body)).toContain('"thinkingLevel":"HIGH"');
    expect(JSON.stringify(body)).toContain('"name":"edit_file"');
  });

  it.each([
    ["MALFORMED_FUNCTION_CALL", "broken_tool_call"],
    ["SAFETY", "refused"],
    ["PROHIBITED_CONTENT", "refused"],
  ])("maps finish reason %s to %s without running tools", async (finishReason, kind) => {
    const client = clientWith(() =>
      sse([chunk([{ functionCall: { id: "fc_1", name: "read_file", args: {} } }], finishReason)]),
    );
    const error = await client
      .complete(request([{ role: "user", content: "x" }]), () => {})
      .catch((e) => e);
    expect(error).toMatchObject({ kind });
  });

  it.each([
    [400, "API key not valid. Please pass a valid API key.", "auth"],
    [429, "Resource has been exhausted", "rate_limit"],
    [503, "The model is overloaded", "rate_limit"],
    [404, "models/nope is not found", "other"],
  ])("maps HTTP %i (%s) to %s", async (status, message, kind) => {
    const client = clientWith(
      () =>
        new Response(JSON.stringify({ error: { code: status, message, status: "X" } }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    const error = await client
      .complete(request([{ role: "user", content: "x" }]), () => {})
      .catch((e) => e);
    expect(error).toMatchObject({ kind });
  });

  it("maps a lost connection", async () => {
    const client = clientWith(() => {
      throw new TypeError("fetch failed");
    });
    const error = await client
      .complete(request([{ role: "user", content: "x" }]), () => {})
      .catch((e) => e);
    expect(error).toMatchObject({ kind: "connection" });
  });
});

describe("toGeminiContents", () => {
  it("replays raw model parts, names function responses, and merges same-role turns", () => {
    const raw = [
      {
        functionCall: { id: "fc_1", name: "read_file", args: { path: "a" } },
        thoughtSignature: "s",
      },
      { functionCall: { name: "search", args: { query: "x" } } },
    ];
    const { systemInstruction, contents } = toGeminiContents([
      { role: "system", content: "rules" },
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "fc_1", name: "read_file", arguments: '{"path":"a"}' },
          { id: "gemini_call_1", name: "search", arguments: '{"query":"x"}' },
        ],
        raw,
      },
      { role: "tool", toolCallId: "fc_1", content: "A" },
      { role: "tool", toolCallId: "gemini_call_1", content: "bad", isError: true },
      { role: "user", content: "[qloop note] undo" },
    ]);

    expect(systemInstruction).toBe("rules");
    expect(contents).toEqual([
      { role: "user", parts: [{ text: "go" }] },
      { role: "model", parts: raw },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "fc_1", name: "read_file", response: { output: "A" } } },
          // A locally made-up id is never sent to Gemini.
          { functionResponse: { name: "search", response: { error: "bad" } } },
          { text: "[qloop note] undo" },
        ],
      },
    ]);
  });
});
