import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../../src/core/agent.ts";
import { LockList } from "../../src/core/locks.ts";
import { Outbox } from "../../src/core/outbox.ts";
import { Workspace } from "../../src/core/workspace.ts";
import { ModelError } from "../../src/model/types.ts";
import { createReadOnlyRegistry } from "../../src/tools/registry.ts";
import { Session } from "../../src/ui/session.ts";
import { plainTheme } from "../../src/ui/theme.ts";
import { FakeModel, type ScriptedReply } from "../fake-model.ts";
import { createTempProject, type TempProject } from "../helpers.ts";
import { FakeTerminal } from "./fake-terminal.ts";

describe("Session", () => {
  let project: TempProject;

  beforeEach(async () => {
    project = await createTempProject({
      "src/app.ts": "export const x = 1;\n",
      ".env": "SECRET=1\n",
    });
  });

  afterEach(() => project.cleanup());

  async function runSession(
    replies: ScriptedReply[],
    terminalOptions: ConstructorParameters<typeof FakeTerminal>[0],
    stepLimit = 25,
  ) {
    const terminal = new FakeTerminal(terminalOptions);
    const workspace = await Workspace.open(project.root, new LockList());
    const outbox = new Outbox();
    const agent = new Agent({
      model: new FakeModel(replies),
      tools: createReadOnlyRegistry(),
      toolContext: { workspace, outbox },
      systemPrompt: "system",
      stepLimit,
    });
    const session = new Session({
      terminal,
      theme: plainTheme,
      agent,
      outbox,
      workspace,
      header: { version: "0.1", folder: "~/app", provider: "groq" },
      lockedFiles: 1,
    });
    const code = await session.run();
    return { code, output: terminal.output };
  }

  const read = (path: string) => ({ name: "read_file", arguments: JSON.stringify({ path }) });

  it("renders a full turn: activity, answer, summary", async () => {
    const { code, output } = await runSession(
      [
        { toolCalls: [read("src/app.ts")], tokens: 1200 },
        { text: "x is 1.", tokens: 300 },
      ],
      { lines: ["what is x?"] },
    );

    expect(code).toBe(0);
    expect(output).toContain("qloop 0.1 · ~/app · groq · 1 file locked\n");
    expect(output).toMatch(/› what is x\?\n\n {2}read {2}src\/app\.ts +1 line\n\n {2}x is 1\.\n/);
    expect(output).toContain("  1 step · 1.5k tokens · 1 file sent\n");
  });

  it("shows locked attempts in the outbox and the exit summary", async () => {
    const { output } = await runSession(
      [{ toolCalls: [read(".env")] }, { text: "It is locked." }],
      { lines: ["read .env", "/outbox", "/exit"] },
    );

    expect(output).toMatch(/read {2}\.env +locked/);
    expect(output).toMatch(/\.env +locked · not sent/);
    expect(output).toContain("session · <1 min · 1 step");
    expect(output).not.toContain("SECRET");
  });

  it("handles help, locked, clear and unknown commands", async () => {
    const { output } = await runSession([], {
      lines: ["/help", "/locked add secrets/**", "/locked", "/clear", "/nope"],
    });

    expect(output).toContain("/outbox");
    expect(output).toContain("locked secrets/**");
    expect(output).toContain("added     secrets/**");
    expect(output).toContain("new conversation · outbox kept");
    expect(output).toContain("unknown command /nope");
  });

  it("asks before continuing past the step limit", async () => {
    const { output } = await runSession(
      [{ toolCalls: [read("src/app.ts")] }, { text: "done" }],
      { lines: ["loop"], keys: ["c"], interactive: true },
      1,
    );

    expect(output).toContain("1 step used · c to continue, s to stop");
    expect(output).toContain("  done\n");
  });

  it("explains a rejected key in one sentence and exits", async () => {
    const { code, output } = await runSession([{ error: new ModelError("auth", "401") }], {
      lines: ["hi", "never read"],
    });

    expect(code).toBe(1);
    expect(output).toContain("Groq rejected the key. Check GROQ_API_KEY.");
    expect(output).not.toContain("never read");
  });

  it("offers a retry when Groq is unreachable, and keeps the message", async () => {
    const { output } = await runSession(
      [{ error: new ModelError("connection", "down") }, { text: "back online" }],
      { lines: ["hi"], keys: ["r"], interactive: true },
    );

    expect(output).toContain("can't reach Groq · r to retry");
    expect(output).toContain("  back online\n");
  });
});
