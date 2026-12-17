import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Workspace } from "./workspace.ts";

/** Folders that are never walked: dependencies, build output, VCS internals. */
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  ".venv",
  "__pycache__",
]);

export interface WalkedFile {
  absolute: string;
  /** Project-relative path with forward slashes. */
  relative: string;
  locked: boolean;
}

async function readDirSafe(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Walks regular files under `start` in a stable order. Symlinks are skipped
 * so a walk can never leave the project. Locked files are yielded with
 * `locked: true` so callers can count them without reading them.
 */
export async function* walkFiles(
  workspace: Workspace,
  start: string,
  signal?: AbortSignal,
): AsyncGenerator<WalkedFile> {
  const entries = await readDirSafe(start);
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    signal?.throwIfAborted();
    const absolute = path.join(start, entry.name);
    const relative = workspace.relative(absolute);

    if (entry.isDirectory()) {
      if (SKIPPED_FOLDERS.has(entry.name) || workspace.locks.isLocked(relative)) continue;
      yield* walkFiles(workspace, absolute, signal);
    } else if (entry.isFile()) {
      yield { absolute, relative, locked: workspace.locks.isLocked(relative) };
    }
  }
}

/** Counts locked files in the project, for the header line. */
export async function countLockedFiles(workspace: Workspace, limit = 20_000): Promise<number> {
  let seen = 0;
  let locked = 0;
  for await (const file of walkFiles(workspace, workspace.root)) {
    if (file.locked) locked++;
    if (++seen >= limit) break;
  }
  return locked;
}
