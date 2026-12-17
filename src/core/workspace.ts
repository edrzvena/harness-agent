import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type LockList, toPosix } from "./locks.ts";

/** The outcome of checking a path the model asked for. */
export type PathCheck =
  | { kind: "ok"; absolute: string; relative: string }
  | { kind: "missing"; relative: string }
  | { kind: "locked"; relative: string; pattern: string }
  | { kind: "outside"; requested: string };

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  if (relative === "") return true;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function realpathOrUndefined(target: string): Promise<string | undefined> {
  try {
    return await realpath(target);
  } catch {
    return undefined;
  }
}

/**
 * The project folder qloop works in. Every path the model asks for goes
 * through {@link Workspace.check}, so the model cannot talk its way past
 * the project boundary or the lock list.
 */
export class Workspace {
  readonly root: string;
  readonly locks: LockList;

  private constructor(root: string, locks: LockList) {
    this.root = root;
    this.locks = locks;
  }

  /** Creates a workspace rooted at the real path of `folder`. */
  static async open(folder: string, locks: LockList): Promise<Workspace> {
    return new Workspace(await realpath(folder), locks);
  }

  /** Project-relative path with forward slashes, "." for the root. */
  relative(absolute: string): string {
    return toPosix(path.relative(this.root, absolute)) || ".";
  }

  /**
   * Resolves a path requested by the model and decides whether it may be used.
   * Symlinks are followed, so a link pointing at a locked or outside file is
   * treated like its target.
   */
  async check(requested: string): Promise<PathCheck> {
    const trimmed = requested.trim() || ".";
    if (trimmed.startsWith("~")) {
      return { kind: "outside", requested: trimmed };
    }

    const absolute = path.resolve(this.root, trimmed);
    if (!isWithin(this.root, absolute)) {
      return { kind: "outside", requested: trimmed };
    }

    const relative = this.relative(absolute);
    const pattern = this.locks.match(relative);
    if (pattern !== undefined) {
      return { kind: "locked", relative, pattern };
    }

    const real = await realpathOrUndefined(absolute);
    if (real === undefined) {
      return { kind: "missing", relative };
    }
    if (!isWithin(this.root, real)) {
      return { kind: "outside", requested: trimmed };
    }

    const realRelative = this.relative(real);
    const realPattern = this.locks.match(realRelative);
    if (realPattern !== undefined) {
      return { kind: "locked", relative, pattern: realPattern };
    }

    return { kind: "ok", absolute: real, relative };
  }

  /** Path shown in the header, with the home folder shortened to "~". */
  displayPath(): string {
    const home = os.homedir();
    return isWithin(home, this.root) ? path.join("~", path.relative(home, this.root)) : this.root;
  }
}

/** True for folders that are clearly not a single project, like home or "/". */
export function looksLikeNonProjectFolder(folder: string, home: string = os.homedir()): boolean {
  const resolved = path.resolve(folder);
  return resolved === path.resolve(home) || resolved === path.parse(resolved).root;
}
