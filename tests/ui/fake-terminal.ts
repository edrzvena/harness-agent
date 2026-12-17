import type { Key, LineResult, Terminal } from "../../src/ui/terminal.ts";

/**
 * A scripted terminal. Lines and keys are consumed in order; once the lines
 * run out, input reports end-of-file so the session exits.
 */
export class FakeTerminal implements Terminal {
  readonly columns: number;
  readonly interactive: boolean;
  output = "";
  readonly #lines: LineResult[];
  readonly #keys: string[];
  #keyListener: ((key: Key) => void) | undefined;

  constructor(options: {
    lines?: string[];
    keys?: string[];
    columns?: number;
    interactive?: boolean;
  }) {
    this.#lines = (options.lines ?? []).map((text) => ({ kind: "line", text }));
    this.#keys = [...(options.keys ?? [])];
    this.columns = options.columns ?? 80;
    this.interactive = options.interactive ?? false;
  }

  write(text: string): void {
    this.output += text;
  }

  async readLine(prompt: string): Promise<LineResult> {
    const next = this.#lines.shift() ?? { kind: "eof" };
    this.output += next.kind === "line" ? `${prompt}${next.text}\n` : prompt;
    return next;
  }

  async readKey(): Promise<Key> {
    return this.#toKey(this.#keys.shift() ?? "escape");
  }

  /** Delivers the scripted keys asynchronously, one per tick. */
  listenKeys(onKey: (key: Key) => void): () => void {
    this.#keyListener = onKey;
    const deliver = () => {
      const name = this.#keys.shift();
      if (name === undefined || !this.#keyListener) return;
      this.#keyListener(this.#toKey(name));
      setTimeout(deliver, 5);
    };
    setTimeout(deliver, 5);
    return () => {
      this.#keyListener = undefined;
    };
  }

  #toKey(name: string): Key {
    return { name, ctrl: false, sequence: name };
  }
}
