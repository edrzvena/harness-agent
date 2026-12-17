import type { Key, LineResult, Terminal } from "../../src/ui/terminal.ts";

/** Text that means qloop is now waiting for a key. */
const KEY_PROMPTS = [
  "y apply",
  "y run once",
  "y undo",
  "c to continue",
  "r to retry",
  "continue? y/n",
];

/**
 * A scripted terminal.
 * - `lines` answer readLine in order; when they run out, input reports end-of-file.
 * - `keys` answer key prompts in order. Each entry is delivered when qloop
 *   prints a prompt that waits for a key, like a person reading the screen.
 *   An entry may hold several space-separated keys pressed one after another.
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
    if (KEY_PROMPTS.some((prompt) => text.includes(prompt))) {
      const entry = this.#keys.shift();
      if (entry !== undefined) setImmediate(() => this.#press(entry.split(" ")));
    }
  }

  async readLine(prompt: string): Promise<LineResult> {
    const next = this.#lines.shift() ?? { kind: "eof" };
    this.output += next.kind === "line" ? `${prompt}${next.text}\n` : prompt;
    return next;
  }

  async readKey(): Promise<Key> {
    return toKey(this.#keys.shift() ?? "escape");
  }

  listenKeys(onKey: (key: Key) => void): () => void {
    this.#keyListener = onKey;
    return () => {
      this.#keyListener = undefined;
    };
  }

  /** Presses keys one per tick, so qloop can react between them. */
  #press(names: string[]): void {
    const [name, ...rest] = names;
    if (name === undefined) return;
    this.#keyListener?.(toKey(name));
    if (rest.length > 0) setImmediate(() => this.#press(rest));
  }
}

function toKey(name: string): Key {
  return { name, ctrl: false, sequence: name };
}
