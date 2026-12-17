import Groq from "groq-sdk";
import { describe, expect, it } from "vitest";
import { readConfig } from "../../src/config.ts";
import { toModelError } from "../../src/model/groq.ts";

describe("toModelError", () => {
  const headers = (entries: Record<string, string> = {}) => new Headers(entries);

  it("maps authentication failures", () => {
    const error = new Groq.AuthenticationError(401, undefined, "bad key", headers());
    expect(toModelError(error).kind).toBe("auth");
  });

  it("maps rate limits and reads retry-after", () => {
    const error = new Groq.RateLimitError(
      429,
      undefined,
      "slow down",
      headers({ "retry-after": "12" }),
    );
    expect(toModelError(error)).toMatchObject({ kind: "rate_limit", retryAfterSeconds: 12 });
  });

  it("maps connection failures", () => {
    expect(toModelError(new Groq.APIConnectionError({ message: "down" })).kind).toBe("connection");
  });

  it("maps tool_use_failed to a broken tool call", () => {
    const error = new Groq.BadRequestError(
      400,
      { error: { code: "tool_use_failed" } },
      "tool_use_failed",
      headers(),
    );
    expect(toModelError(error).kind).toBe("broken_tool_call");
  });

  it("maps user aborts", () => {
    expect(toModelError(new Groq.APIUserAbortError()).kind).toBe("aborted");
  });
});

describe("readConfig", () => {
  it("reads the key and falls back to the default model", () => {
    expect(readConfig({ GROQ_API_KEY: " k " })).toEqual({
      apiKey: "k",
      model: "openai/gpt-oss-120b",
    });
  });

  it("treats a blank key as missing and honors QLOOP_MODEL", () => {
    expect(readConfig({ GROQ_API_KEY: "  ", QLOOP_MODEL: "m" })).toEqual({
      apiKey: undefined,
      model: "m",
    });
  });
});
