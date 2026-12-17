import { readFile, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalRequest, Decision } from "../../src/core/approval.ts";
import { ChangeLog } from "../../src/core/changes.ts";
import { CommandLog } from "../../src/core/commands.ts";
import { LockList } from "../../src/core/locks.ts";
import { Outbox } from "../../src/core/outbox.ts";
import { Workspace } from "../../src/core/workspace.ts";
import { createDefaultRegistry } from "../../src/tools/registry.ts";
import type { ToolContext, ToolResult } from "../../src/tools/types.ts";
import { createTempProject, type TempProject } from "../helpers.ts";

describe("edit_file and write_file", () => {
  let project: TempProject;
  let context: ToolContext;
  let requests: ApprovalRequest[];
  let decision: Decision;
  const registry = createDefaultRegistry();

  async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const outcome = await registry.call(name, JSON.stringify(args), context);
    if (outcome.kind !== "ok") throw new Error(outcome.reason);
    return outcome.result;
  }

  const fileText = (relative: string) => readFile(path.join(project.root, relative), "utf8");

  beforeEach(async () => {
    project = await createTempProject({
      "src/date.ts": "export function formatDate(d) {\n  return d.toISOString();\n}\n",
      ".env": "SECRET=1\n",
    });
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

  it("asks with a full diff before changing a file, then applies it", async () => {
    const result = await call("edit_file", {
      path: "src/date.ts",
      old_text: "formatDate",
      new_text: "formatTanggal",
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ kind: "edit", path: "src/date.ts", isNewFile: false });
    expect(result.activity).toEqual({ verb: "edit", target: "src/date.ts", detail: "+1 −1" });
    expect(await fileText("src/date.ts")).toContain("function formatTanggal(d)");
    expect(context.changes.entries).toHaveLength(1);
  });

  it("leaves the file untouched when the user skips", async () => {
    decision = { kind: "skip" };
    const result = await call("edit_file", { path: "src/date.ts", old_text: "d)", new_text: "x)" });
    expect(result.activity.detail).toBe("skipped");
    expect(result.content).toContain("declined");
    expect(await fileText("src/date.ts")).toContain("formatDate(d)");
    expect(context.changes.entries).toHaveLength(0);
  });

  it("passes the user's reason back to the model", async () => {
    decision = { kind: "skip", reason: "use a toast, not throw" };
    const result = await call("edit_file", { path: "src/date.ts", old_text: "d)", new_text: "x)" });
    expect(result.content).toContain("use a toast, not throw");
    expect(result.activity.detail).toBe("skipped with reason");
  });

  it("rejects old_text that is missing or ambiguous without asking", async () => {
    const missing = await call("edit_file", {
      path: "src/date.ts",
      old_text: "nope",
      new_text: "",
    });
    expect(missing.activity.detail).toBe("no match");
    const ambiguous = await call("edit_file", { path: "src/date.ts", old_text: "d", new_text: "" });
    expect(ambiguous.activity.detail).toBe("ambiguous match");
    expect(requests).toHaveLength(0);
  });

  it("creates new files, including parent folders", async () => {
    const result = await call("write_file", { path: "docs-site/new/readme.md", content: "# Hi\n" });
    expect(requests[0]).toMatchObject({ kind: "edit", isNewFile: true });
    expect(result.activity.detail).toBe("+1 −0");
    expect(await fileText("docs-site/new/readme.md")).toBe("# Hi\n");
    expect(context.changes.last?.before).toBeNull();
  });

  it("never writes locked files and never asks about them", async () => {
    const result = await call("write_file", { path: ".env", content: "SECRET=2\n" });
    expect(result.activity).toMatchObject({ detail: "locked", blocked: true });
    expect(requests).toHaveLength(0);
    expect(await fileText(".env")).toBe("SECRET=1\n");
  });

  it("never writes outside the project, even through a symlinked folder", async () => {
    await symlink(os.tmpdir(), path.join(project.root, "out"));
    const viaLink = await call("write_file", { path: "out/evil.txt", content: "x" });
    const viaDots = await call("write_file", { path: "../evil.txt", content: "x" });
    expect(viaLink.activity.blocked).toBe(true);
    expect(viaDots.activity.blocked).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("does not ask when nothing would change", async () => {
    const current = await fileText("src/date.ts");
    const result = await call("write_file", { path: "src/date.ts", content: current });
    expect(result.activity.detail).toBe("no change");
    expect(requests).toHaveLength(0);
  });

  it("treats a non-string new_text as a broken call", async () => {
    const outcome = await registry.call(
      "edit_file",
      JSON.stringify({ path: "src/date.ts", old_text: "d", new_text: 3 }),
      context,
    );
    expect(outcome.kind).toBe("broken");
  });
});
