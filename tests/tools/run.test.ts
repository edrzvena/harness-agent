import { access } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalRequest, Decision } from "../../src/core/approval.ts";
import { ChangeLog } from "../../src/core/changes.ts";
import { CommandLog, commandEnvironment, runShellCommand } from "../../src/core/commands.ts";
import { LockList } from "../../src/core/locks.ts";
import { Outbox } from "../../src/core/outbox.ts";
import { Workspace } from "../../src/core/workspace.ts";
import { createDefaultRegistry } from "../../src/tools/registry.ts";
import { lockedMention } from "../../src/tools/run.ts";
import type { ToolContext, ToolResult } from "../../src/tools/types.ts";
import { createTempProject, type TempProject } from "../helpers.ts";

describe("runShellCommand", () => {
  it("captures combined output and the exit code", async () => {
    const run = await runShellCommand("echo out; echo err 1>&2; exit 3", process.cwd());
    expect(run.exitCode).toBe(3);
    expect(run.output).toContain("out");
    expect(run.output).toContain("err");
    expect(run.stopped).toBe(false);
  });

  it("stops the process when the signal aborts", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const run = await runShellCommand("sleep 10", process.cwd(), controller.signal);
    expect(run.stopped).toBe(true);
    expect(run.durationMs).toBeLessThan(5000);
  });

  it("never passes provider keys or qloop settings to commands", () => {
    const env = commandEnvironment({
      ANTHROPIC_API_KEY: "k",
      ANTHROPIC_AUTH_TOKEN: "t",
      GEMINI_API_KEY: "g",
      QLOOP_MODEL: "m",
      PATH: "/bin",
    });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.QLOOP_MODEL).toBeUndefined();
    expect(env.PATH).toBe("/bin");
  });
});

describe("lockedMention", () => {
  const locks = new LockList();
  it("spots locked files in a command", () => {
    expect(lockedMention("cat .env", locks)).toBe(".env");
    expect(lockedMention("cp ./certs/server.pem /tmp", locks)).toBe("*.pem");
    expect(lockedMention("npm test", locks)).toBeUndefined();
  });
});

describe("run_command", () => {
  let project: TempProject;
  let context: ToolContext;
  let requests: ApprovalRequest[];
  let decision: Decision;
  const registry = createDefaultRegistry();

  async function run(command: string): Promise<ToolResult> {
    const outcome = await registry.call("run_command", JSON.stringify({ command }), context);
    if (outcome.kind !== "ok") throw new Error(outcome.reason);
    return outcome.result;
  }

  beforeEach(async () => {
    project = await createTempProject({ "package.json": "{}\n" });
    requests = [];
    decision = { kind: "approve" };
    context = {
      workspace: await Workspace.open(project.root, new LockList()),
      outbox: new Outbox(),
      changes: new ChangeLog(),
      commands: new CommandLog(),
      approve: async (request) => {
        requests.push(request);
        return decision;
      },
    };
  });

  afterEach(() => project.cleanup());

  it("asks with the exact command and folder, then runs it in the project root", async () => {
    const result = await run("pwd");
    expect(requests[0]).toMatchObject({ kind: "run", command: "pwd" });
    expect(result.content).toContain(project.root);
    expect(result.activity.detail).toMatch(/^exit 0 · \d+\.\ds$/);
    expect(context.commands.last?.command).toBe("pwd");
    expect(context.outbox.entries).toMatchObject([
      { kind: "output", label: "pwd", status: "sent" },
    ]);
  });

  it("does nothing when skipped", async () => {
    decision = { kind: "skip", reason: "not now" };
    const result = await run("touch created.txt");
    expect(result.activity.detail).toBe("skipped with reason");
    expect(result.content).toContain("not now");
    await expect(access(path.join(project.root, "created.txt"))).rejects.toThrow();
    expect(context.commands.last).toBeUndefined();
  });

  it("never treats apply-all as approval for a command", async () => {
    decision = { kind: "approve_all" };
    const result = await run("touch created.txt");
    expect(result.activity.detail).toBe("skipped");
    await expect(access(path.join(project.root, "created.txt"))).rejects.toThrow();
  });

  it("warns about commands that mention locked files", async () => {
    await run("cat .env || true");
    expect(requests[0]).toMatchObject({ mentionsLocked: ".env" });
  });

  it("shows the last lines of long output under the activity", async () => {
    const result = await run("seq 1 20");
    expect(result.activity.extra).toEqual([
      "… last 6 lines, full output with /last",
      "15",
      "16",
      "17",
      "18",
      "19",
      "20",
    ]);
  });
});
