import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnvFile, readConfig } from "../src/config.ts";
import { createTempProject } from "./helpers.ts";

describe("readConfig", () => {
  it("reads the key and falls back to Claude Haiku 5.5 at high effort", () => {
    expect(readConfig({ ANTHROPIC_API_KEY: " k " })).toEqual({
      apiKey: "k",
      model: "claude-haiku-5-5",
      effort: "high",
    });
  });

  it("treats a blank key as missing and honors QLOOP_MODEL and QLOOP_EFFORT", () => {
    expect(
      readConfig({
        ANTHROPIC_API_KEY: "  ",
        QLOOP_MODEL: "claude-sonnet-5-5",
        QLOOP_EFFORT: "Medium",
      }),
    ).toEqual({ apiKey: undefined, model: "claude-sonnet-5-5", effort: "medium" });
  });

  it("ignores an unknown effort value", () => {
    expect(readConfig({ QLOOP_EFFORT: "turbo" }).effort).toBe("high");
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
