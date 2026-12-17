import { describe, expect, it } from "vitest";
import { ClaudeModelClient, splitAtFallback, toClaudeMessages } from "../../src/model/claude.ts";
import type { ChatMessage, ModelRequest } from "../../src/model/types.ts";
import { createDefaultRegistry } from "../../src/tools/registry.ts";

/** Builds a streamed Messages API response from a list of SSE events. */
function sse(events: object[]): Response {
  const body = events
    .map(
      (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const messageStart = {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 1,
      cache_creation_input_tokens: 400,
      cache_read_input_tokens: 500,
    },
  },
};

const textBlock = (index: number, text: string) => [
  { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index, delta: { type: "text_delta", text } },
  { type: "content_block_stop", index },
];

const toolBlock = (index: number, id: string, input: object) => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id, name: "read_file", input: {} },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
  },
  { type: "content_block_stop", index },
];

const finish = (stopReason: string) => [
  {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 50 },
  },
  { type: "message_stop" },
];

interface Captured {
  body: Record<string, unknown>;
  headers: Headers;
}

function clientWith(response: () => Response, captured: Captured[] = [], model?: string) {
  const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
    captured.push({
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    return response();
  }) as typeof fetch;
  return new ClaudeModelClient({
    apiKey: "test-key",
    effort: "high",
    fetch: fakeFetch,
    ...(model ? { model } : {}),
  });
}

const request = (messages: ChatMessage[]): ModelRequest => ({
  messages,
  tools: createDefaultRegistry().definitions(),
});

describe("ClaudeModelClient", () => {
  it("streams text and returns tool calls with token totals", async () => {
    const captured: Captured[] = [];
    const client = clientWith(
      () =>
        sse([
          messageStart,
          ...textBlock(0, "Let me look."),
          ...toolBlock(1, "toolu_1", { path: "src/app.ts" }),
          ...finish("tool_use"),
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
      { id: "toolu_1", name: "read_file", arguments: '{"path":"src/app.ts"}' },
    ]);
    expect(response.tokens).toBe(100 + 400 + 500 + 50);
    expect(response.raw).toHaveLength(2);

    const { body, headers } = captured[0] as Captured;
    expect(body).toMatchObject({
      model: "claude-haiku-5-5",
      stream: true,
      system: "be brief",
      messages: [{ role: "user", content: "what is in app.ts?" }],
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
    });
    expect(body.thinking).toBeUndefined();
    // Haiku has no server-side refusal fallback, so none is requested.
    expect(body.fallbacks).toBeUndefined();
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools.map((tool) => tool.name)).toContain("edit_file");
    expect(tools.every((tool) => tool.eager_input_streaming === true)).toBe(true);
    expect(headers.get("anthropic-beta") ?? "").not.toContain("server-side-fallback");
  });

  it("asks for server-side refusal fallbacks on models that support them", async () => {
    const captured: Captured[] = [];
    const client = clientWith(
      () => sse([messageStart, ...textBlock(0, "ok"), ...finish("end_turn")]),
      captured,
      "claude-opus-5-5",
    );
    await client.complete(request([{ role: "user", content: "x" }]), () => {});
    const { body, headers } = captured[0] as Captured;
    expect(body).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default" });
    expect(headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  });

  it("never runs tools from a refused turn", async () => {
    const client = clientWith(() =>
      sse([messageStart, ...toolBlock(0, "toolu_1", { path: "a" }), ...finish("refusal")]),
    );
    await expect(
      client.complete(request([{ role: "user", content: "x" }]), () => {}),
    ).rejects.toMatchObject({
      kind: "refused",
    });
  });

  it("refuses to run a tool call cut off at max_tokens", async () => {
    const client = clientWith(() =>
      sse([messageStart, ...toolBlock(0, "toolu_1", { path: "a" }), ...finish("max_tokens")]),
    );
    await expect(
      client.complete(request([{ role: "user", content: "x" }]), () => {}),
    ).rejects.toMatchObject({
      kind: "other",
    });
  });

  it.each([
    [401, {}, "auth", undefined],
    [429, { "retry-after": "7" }, "rate_limit", 7],
    [529, {}, "rate_limit", 10],
    [404, {}, "other", undefined],
  ])("maps HTTP %i to %s", async (status, headers, kind, retryAfter) => {
    const client = clientWith(
      () =>
        new Response(JSON.stringify({ type: "error", error: { type: "error", message: "nope" } }), {
          status,
          headers: { "content-type": "application/json", ...headers },
        }),
    );
    const error = await client
      .complete(request([{ role: "user", content: "x" }]), () => {})
      .catch((e) => e);
    expect(error).toMatchObject({ kind });
    if (retryAfter !== undefined) expect(error.retryAfterSeconds).toBe(retryAfter);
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

  it("maps Esc to aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const client = clientWith(() => sse([messageStart, ...finish("end_turn")]));
    const error = await client
      .complete(
        { ...request([{ role: "user", content: "x" }]), signal: controller.signal },
        () => {},
      )
      .catch((e) => e);
    expect(error).toMatchObject({ kind: "aborted" });
  });
});

describe("toClaudeMessages", () => {
  it("replays raw assistant content unchanged and groups tool results in one message", () => {
    const raw = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
      { type: "tool_use", id: "t2", name: "read_file", input: { path: "b" } },
    ];
    const { system, messages } = toClaudeMessages([
      { role: "system", content: "rules" },
      { role: "user", content: "go" },
      { role: "assistant", content: "", toolCalls: [], raw },
      { role: "tool", toolCallId: "t1", content: "A" },
      { role: "tool", toolCallId: "t2", content: "bad args", isError: true },
      { role: "user", content: "[qloop note] the user undid a change" },
    ]);

    expect(system).toBe("rules");
    expect(messages).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: raw },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "A" },
          { type: "tool_result", tool_use_id: "t2", content: "bad args", is_error: true },
        ],
      },
      { role: "user", content: "[qloop note] the user undid a change" },
    ]);
  });

  it("rebuilds assistant content when no raw content is stored", () => {
    const { messages } = toClaudeMessages([
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: "reading",
        toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"a"}' }],
      },
    ]);
    expect(messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "reading" },
        { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
      ],
    });
  });
});

describe("splitAtFallback", () => {
  it("keeps everything when no fallback happened", () => {
    const content = [{ type: "text", text: "hi", citations: null }] as never[];
    expect(splitAtFallback(content)).toEqual({ replay: content, active: content });
  });

  it("drops the declined attempt's thinking and tool calls but keeps its text and the marker", () => {
    const content = [
      { type: "thinking", thinking: "", signature: "s1" },
      { type: "text", text: "partial", citations: null },
      { type: "tool_use", id: "t0", name: "run_command", input: {} },
      { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" } },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
    ] as never[];
    const { replay, active } = splitAtFallback(content);
    expect(replay.map((block: { type: string }) => block.type)).toEqual([
      "text",
      "fallback",
      "tool_use",
    ]);
    expect(active).toEqual([content[4]]);
  });
});
