import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChangeLog } from "../../src/core/changes.ts";
import { createTempProject, type TempProject } from "../helpers.ts";

describe("ChangeLog", () => {
  let project: TempProject;
  let log: ChangeLog;
  const file = (name: string) => path.join(project.root, name);

  beforeEach(async () => {
    project = await createTempProject({ "a.ts": "one\n" });
    log = new ChangeLog();
  });

  afterEach(() => project.cleanup());

  async function apply(name: string, before: string | null, after: string, added = 1, removed = 1) {
    await writeFile(file(name), after);
    log.record({ path: name, absolute: file(name), before, after, added, removed });
  }

  it("previews the reverse diff against the file as it is now", async () => {
    await apply("a.ts", "one\n", "two\n");
    const preview = await log.previewUndo();
    expect(preview?.change.path).toBe("a.ts");
    expect(preview?.diff).toMatchObject({ added: 1, removed: 1 });
  });

  it("restores the previous content, newest change first", async () => {
    await apply("a.ts", "one\n", "two\n");
    await apply("a.ts", "two\n", "three\n");
    await log.undoLast();
    expect(await readFile(file("a.ts"), "utf8")).toBe("two\n");
    await log.undoLast();
    expect(await readFile(file("a.ts"), "utf8")).toBe("one\n");
    expect(await log.undoLast()).toBeUndefined();
  });

  it("deletes a file that the change created", async () => {
    await apply("new.ts", null, "fresh\n", 1, 0);
    await log.undoLast();
    await expect(access(file("new.ts"))).rejects.toThrow();
  });

  it("sums changes per file for the session summary", async () => {
    await apply("a.ts", "one\n", "two\n", 2, 1);
    await apply("b.ts", null, "b\n", 1, 0);
    await apply("a.ts", "two\n", "three\n", 1, 1);
    expect(log.summary()).toEqual([
      { path: "a.ts", added: 3, removed: 2 },
      { path: "b.ts", added: 1, removed: 0 },
    ]);
  });
});
