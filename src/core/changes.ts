import { readFile, unlink, writeFile } from "node:fs/promises";
import { type Diff, diffLines } from "./diff.ts";

/** A file change qloop applied, with the previous content kept for undo. */
export interface FileChange {
  path: string;
  absolute: string;
  /** Content before the change; null when the file was created. */
  before: string | null;
  after: string;
  added: number;
  removed: number;
}

export interface ChangedFileSummary {
  path: string;
  added: number;
  removed: number;
}

/**
 * Every file change applied this session, newest last. Kept in memory only:
 * undo covers file changes made by qloop, never the effects of commands.
 */
export class ChangeLog {
  readonly #changes: FileChange[] = [];

  record(change: FileChange): void {
    this.#changes.push(change);
  }

  get entries(): readonly FileChange[] {
    return this.#changes;
  }

  get last(): FileChange | undefined {
    return this.#changes.at(-1);
  }

  /** Per-file totals for the session summary, in first-changed order. */
  summary(): ChangedFileSummary[] {
    const totals = new Map<string, ChangedFileSummary>();
    for (const change of this.#changes) {
      const entry = totals.get(change.path) ?? { path: change.path, added: 0, removed: 0 };
      entry.added += change.added;
      entry.removed += change.removed;
      totals.set(change.path, entry);
    }
    return [...totals.values()];
  }

  /** The diff that undoing the last change would apply to the file as it is now. */
  async previewUndo(): Promise<{ change: FileChange; diff: Diff } | undefined> {
    const change = this.last;
    if (!change) return undefined;
    const current = await readFile(change.absolute, "utf8").catch(() => "");
    return { change, diff: diffLines(current, change.before ?? "") };
  }

  /** Restores the file from before the last change and forgets that change. */
  async undoLast(): Promise<FileChange | undefined> {
    const change = this.#changes.pop();
    if (!change) return undefined;
    if (change.before === null) {
      await unlink(change.absolute).catch(() => undefined);
    } else {
      await writeFile(change.absolute, change.before);
    }
    return change;
  }
}
