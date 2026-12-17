import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** A temporary project folder populated from a map of relative path to content. */
export interface TempProject {
  root: string;
  cleanup: () => Promise<void>;
}

export async function createTempProject(files: Record<string, string>): Promise<TempProject> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "qloop-test-")));
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}
