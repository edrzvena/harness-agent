/** What kind of local content left (or tried to leave) the machine. */
export type OutboxKind = "file" | "listing" | "search" | "output";

/**
 * - `sent`: the content was sent to the model provider.
 * - `locked`: the model asked for a locked file; nothing was sent.
 * - `outside`: the model asked for a path outside the project; nothing was sent.
 */
export type OutboxStatus = "sent" | "locked" | "outside";

export interface OutboxEntry {
  time: Date;
  kind: OutboxKind;
  /** What was sent, e.g. a file path or a search query. */
  label: string;
  /** How much was sent, e.g. "88 lines". Empty for blocked attempts. */
  size: string;
  status: OutboxStatus;
}

export interface OutboxSummary {
  files: number;
  listings: number;
  searches: number;
  outputs: number;
  blocked: number;
}

/**
 * A session-long record of every piece of local content sent to the model,
 * plus every attempt that was blocked. It survives /clear on purpose.
 */
export class Outbox {
  readonly #entries: OutboxEntry[] = [];
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  record(entry: Omit<OutboxEntry, "time">): void {
    this.#entries.push({ ...entry, time: this.#now() });
  }

  get entries(): readonly OutboxEntry[] {
    return this.#entries;
  }

  /** Summary of entries from index `from` onward (0 = whole session). */
  summary(from = 0): OutboxSummary {
    const summary: OutboxSummary = { files: 0, listings: 0, searches: 0, outputs: 0, blocked: 0 };
    for (const entry of this.#entries.slice(from)) {
      if (entry.status !== "sent") {
        summary.blocked++;
        continue;
      }
      switch (entry.kind) {
        case "file":
          summary.files++;
          break;
        case "listing":
          summary.listings++;
          break;
        case "search":
          summary.searches++;
          break;
        case "output":
          summary.outputs++;
          break;
      }
    }
    return summary;
  }
}
