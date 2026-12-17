import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnvFile, missingKeyMessage, readConfig } from "../src/config.ts";
import { createTempProject } from "./helpers.ts";

describe("readConfig", () => {
  it("uses Claude Haiku 5.5 at high effort when the Claude key is set", () => {
    expect(readConfig({ ANTHROPIC_API_KEY: " k " })).toEqual({
      provider: "claude",
      apiKey: "k",
      model: "claude-haiku-5-5",
      effort: "high",
    });
  });

  it("switches to Gemini automatically when only the Gemini key is set", () => {
    expect(readConfig({ GEMINI_API_KEY: "g" })).toEqual({
      provider: "gemini",
      apiKey: "g",
      model: "gemini-3.8-flash",
      effort: "high",
    });
  });

  it("prefers Claude when both keys are set, unless QLOOP_PROVIDER says otherwise", () => {
    const both = { ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" };
    expect(readConfig(both).provider).toBe("claude");
    expect(readConfig({ ...both, QLOOP_PROVIDER: "Gemini" })).toMatchObject({
      provider: "gemini",
      apiKey: "g",
    });
  });

  it("treats a blank key as missing and honors QLOOP_MODEL and QLOOP_EFFORT", () => {
    expect(
      readConfig({
        ANTHROPIC_API_KEY: "  ",
        QLOOP_MODEL: "claude-sonnet-5-5",
        QLOOP_EFFORT: "Medium",
      }),
    ).toEqual({
      provider: "claude",
      apiKey: undefined,
      model: "claude-sonnet-5-5",
      effort: "medium",
    });
  });

  it("ignores unknown provider and effort values", () => {
    const config = readConfig({ QLOOP_PROVIDER: "openai", QLOOP_EFFORT: "turbo" });
    expect(config).toMatchObject({ provider: "claude", effort: "high" });
  });

  it("names the right key when one is missing", () => {
    expect(missingKeyMessage(readConfig({}), {})).toContain(
      "Set ANTHROPIC_API_KEY (Claude) or GEMINI_API_KEY (Gemini)",
    );
    const env = { QLOOP_PROVIDER: "gemini" };
    expect(missingKeyMessage(readConfig(env), env)).toContain("Set GEMINI_API_KEY");
  });
});

describe("loadEnvFile", () => {
  it("fills missing variables from the file but never overrides the shell", async () => {
    const project = await createTempProject({});
    const file = path.join(project.root, ".env");
    await writeFile(file, "ANTHROPIC_API_KEY=from-file\nQLOOP_MODEL=file-model\n");
    const env: NodeJS.ProcessEnv = { QLOOP_MODEL: "shell-model" };

    loadEnvFile(file, env);

    expect(env).toEqual({ ANTHROPIC_API_KEY: "from-file", QLOOP_MODEL: "shell-model" });
    await project.cleanup();
  });

  it("does nothing when the file does not exist", () => {
    const env: NodeJS.ProcessEnv = {};
    loadEnvFile("/nonexistent/qloop/.env", env);
    expect(env).toEqual({});
  });
});
