import { symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LockList } from "../../src/core/locks.ts";
import { looksLikeNonProjectFolder, Workspace } from "../../src/core/workspace.ts";
import { createTempProject, type TempProject } from "../helpers.ts";

describe("Workspace.check", () => {
  let project: TempProject;
  let workspace: Workspace;

  beforeEach(async () => {
    project = await createTempProject({
      "src/app.ts": "export {};\n",
      ".env": "SECRET=1\n",
    });
    workspace = await Workspace.open(project.root, new LockList());
  });

  afterEach(() => project.cleanup());

  it("allows files inside the project", async () => {
    const result = await workspace.check("src/app.ts");
    expect(result).toMatchObject({ kind: "ok", relative: "src/app.ts" });
  });

  it("treats an empty path as the project root", async () => {
    expect(await workspace.check("")).toMatchObject({ kind: "ok", relative: "." });
  });

  it("refuses locked files", async () => {
    expect(await workspace.check(".env")).toMatchObject({ kind: "locked", pattern: ".env" });
  });

  it("refuses locked files even when they do not exist", async () => {
    expect(await workspace.check("other/.env.local")).toMatchObject({ kind: "locked" });
  });

  it.each(["../outside.txt", "../../etc/passwd", "/etc/passwd", "~/.ssh/id_rsa", "src/../../x"])(
    "refuses %s as outside the project",
    async (requested) => {
      expect(await workspace.check(requested)).toMatchObject({ kind: "outside" });
    },
  );

  it("allows absolute paths that point inside the project", async () => {
    const result = await workspace.check(path.join(project.root, "src/app.ts"));
    expect(result).toMatchObject({ kind: "ok", relative: "src/app.ts" });
  });

  it("reports missing files", async () => {
    expect(await workspace.check("src/nope.ts")).toMatchObject({ kind: "missing" });
  });

  it("follows symlinks to locked files", async () => {
    await symlink(path.join(project.root, ".env"), path.join(project.root, "notes.txt"));
    expect(await workspace.check("notes.txt")).toMatchObject({ kind: "locked" });
  });

  it("refuses new files under a folder symlink that leaves the project", async () => {
    await symlink(os.tmpdir(), path.join(project.root, "out"));
    expect(await workspace.check("out/new-file.ts")).toMatchObject({ kind: "outside" });
    expect(await workspace.check("out/deep/new-file.ts")).toMatchObject({ kind: "outside" });
  });

  it("refuses dangling symlinks", async () => {
    await symlink("/nonexistent-qloop-target", path.join(project.root, "dangling"));
    expect(await workspace.check("dangling")).toMatchObject({ kind: "outside" });
  });

  it("resolves where a new file would be created", async () => {
    const result = await workspace.check("src/new/deep.ts");
    expect(result).toEqual({
      kind: "missing",
      absolute: path.join(project.root, "src/new/deep.ts"),
      relative: "src/new/deep.ts",
    });
  });

  it("follows symlinks that leave the project", async () => {
    await symlink(os.tmpdir(), path.join(project.root, "tmp-link"));
    expect(await workspace.check("tmp-link")).toMatchObject({ kind: "outside" });
  });
});

describe("looksLikeNonProjectFolder", () => {
  it("flags the home folder and the filesystem root", () => {
    expect(looksLikeNonProjectFolder("/Users/me", "/Users/me")).toBe(true);
    expect(looksLikeNonProjectFolder("/", "/Users/me")).toBe(true);
  });

  it("accepts a normal project folder", () => {
    expect(looksLikeNonProjectFolder("/Users/me/projects/app", "/Users/me")).toBe(false);
  });
});
