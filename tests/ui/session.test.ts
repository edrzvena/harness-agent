import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../../src/core/agent.ts";
import { ChangeLog } from "../../src/core/changes.ts";
import { CommandLog } from "../../src/core/commands.ts";
import { LockList } from "../../src/core/locks.ts";
import { Outbox } from "../../src/core/outbox.ts";
import { Workspace } from "../../src/core/workspace.ts";
import { ModelError } from "../../src/model/types.ts";
import { createDefaultRegistry } from "../../src/tools/registry.ts";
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
    const changes = new ChangeLog();
    const commands = new CommandLog();
    const model = new FakeModel(replies);
    const agent = new Agent({
      model,
      tools: createDefaultRegistry(),
      toolContext: { workspace, outbox, changes, commands },
      systemPrompt: "system",
      stepLimit,
    });
    const session = new Session({
      terminal,
      theme: plainTheme,
      agent,
      outbox,
      workspace,
      changes,
      commands,
      header: { version: "0.1", folder: "~/app", provider: "claude" },
      lockedFiles: 1,
    });
    const code = await session.run();
    const file = await readFile(path.join(project.root, "src/app.ts"), "utf8");
    return { code, output: terminal.output, model, file };
  }

  const read = (file: string) => ({ name: "read_file", arguments: JSON.stringify({ path: file }) });
  const edit = (oldText: string, newText: string) => ({
    name: "edit_file",
    arguments: JSON.stringify({ path: "src/app.ts", old_text: oldText, new_text: newText }),
  });

  describe("approvals", () => {
    it("applies a change only after y, and shows the diff first", async () => {
      const { output, file } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Changed." }],
        { lines: ["set x to 2"], keys: ["y"], interactive: true },
      );
      expect(output).toContain("y apply   n skip   r skip + reason   a apply all");
      expect(output).toMatch(/1 − export const x = 1;/);
      expect(output).toMatch(/edit {2}src\/app\.ts +\+1 −1/);
      expect(file).toBe("export const x = 2;\n");
    });

    it("ignores Enter: only a deliberate key decides", async () => {
      const { output, file } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Okay." }],
        { lines: ["set x to 2"], keys: ["return space n"], interactive: true },
      );
      expect(output).toMatch(/edit {2}src\/app\.ts +skipped/);
      expect(file).toBe("export const x = 1;\n");
    });

    it("sends the reason typed after r to the model", async () => {
      const { model, file } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Understood." }],
        { lines: ["set x to 2", "use 3 instead"], keys: ["r"], interactive: true },
      );
      expect(JSON.stringify(model.requests[1]?.messages)).toContain("use 3 instead");
      expect(file).toBe("export const x = 1;\n");
    });

    it("a applies every file change in this task after one prompt", async () => {
      const { output, file } = await runSession(
        [
          { toolCalls: [edit("x = 1", "x = 2")] },
          { toolCalls: [edit("x = 2", "x = 3")] },
          { text: "Done." },
        ],
        { lines: ["bump x twice"], keys: ["a"], interactive: true },
      );
      expect(output.match(/a apply all/g)).toHaveLength(1);
      expect(file).toBe("export const x = 3;\n");
    });

    it("forgets apply-all when the user sends a new message", async () => {
      const { output, file } = await runSession(
        [
          { toolCalls: [edit("x = 1", "x = 2")] },
          { text: "One." },
          { toolCalls: [edit("x = 2", "x = 3")] },
          { text: "Two." },
        ],
        { lines: ["first", "second"], keys: ["a", "n"], interactive: true },
      );
      expect(output.match(/a apply all/g)).toHaveLength(2);
      expect(file).toBe("export const x = 2;\n");
    });

    it("runs an approved command and shows its full output with /last", async () => {
      const run = { name: "run_command", arguments: JSON.stringify({ command: "seq 1 10" }) };
      const { output } = await runSession([{ toolCalls: [run] }, { text: "Ran it." }], {
        lines: ["count", "/last"],
        keys: ["y"],
        interactive: true,
      });
      expect(output).toContain("y run once   n skip   r skip + reason");
      expect(output).not.toContain("a apply all");
      expect(output).toMatch(/run {3}seq 1 10 +exit 0 · /);
      expect(output).toContain("… last 6 lines, full output with /last");
      expect(output).toMatch(/\$ seq 1 10 · exit 0 · [\d.]+s\n\n {2}1\n {2}2\n/);
    });

    it("/undo shows the reverse diff and restores the file on y", async () => {
      const { output, file, model } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Changed." }, { text: "Noted." }],
        { lines: ["set x to 2", "/undo", "what now?"], keys: ["y", "y"], interactive: true },
      );
      expect(output).toContain("y undo   n keep");
      expect(output).toMatch(/undo {2}src\/app\.ts {2}restored/);
      expect(file).toBe("export const x = 1;\n");
      // The model hears about the undo with the next message.
      expect(JSON.stringify(model.requests[2]?.messages)).toContain("undid your last change");
    });

    it("/undo keeps the file on n", async () => {
      const { output, file } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Changed." }],
        { lines: ["set x to 2", "/undo"], keys: ["y", "n"], interactive: true },
      );
      expect(output).toContain("  kept");
      expect(file).toBe("export const x = 2;\n");
    });

    it("/undo says when there is nothing to undo", async () => {
      const { output } = await runSession([], { lines: ["/undo"], interactive: true });
      expect(output).toContain("nothing to undo · undo covers file changes made by qloop");
    });

    it("declines changes when there is no interactive terminal", async () => {
      const { file } = await runSession(
        [{ toolCalls: [edit("x = 1", "x = 2")] }, { text: "Could not." }],
        { lines: ["set x to 2"] },
      );
      expect(file).toBe("export const x = 1;\n");
    });
  });

  it("renders a full turn: activity, answer, summary", async () => {
    const { code, output } = await runSession(
      [
        { toolCalls: [read("src/app.ts")], tokens: 1200 },
        { text: "x is 1.", tokens: 300 },
      ],
      { lines: ["what is x?"] },
    );

    expect(code).toBe(0);
    expect(output).toContain("qloop 0.1 · ~/app · claude · 1 file locked\n");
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
    expect(output).toContain("Claude rejected the key. Check ANTHROPIC_API_KEY.");
    expect(output).not.toContain("never read");
  });

  it("offers a retry when Claude is unreachable, and keeps the message", async () => {
    const { output } = await runSession(
      [{ error: new ModelError("connection", "can't reach Claude") }, { text: "back online" }],
      { lines: ["hi"], keys: ["r"], interactive: true },
    );

    expect(output).toContain("can't reach Claude · r to retry");
    expect(output).toContain("  back online\n");
  });
});
