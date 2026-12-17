import readline from "node:readline";

/** A single key press, as reported by Node's readline keypress events. */
export interface Key {
  name: string;
  ctrl: boolean;
  sequence: string;
}

export type LineResult =
  | { kind: "line"; text: string }
  | { kind: "interrupt" } // ctrl+c
  | { kind: "eof" }; // ctrl+d or closed input

/**
 * Everything the session needs from a terminal. The session only talks to
 * this interface, so it can be tested with a scripted fake.
 */
export interface Terminal {
  readonly columns: number;
  /** True when keys can be read one at a time (a real TTY). */
  readonly interactive: boolean;
  write(text: string): void;
  readLine(prompt: string): Promise<LineResult>;
  readKey(): Promise<Key>;
  /** Calls `onKey` for each key press until the returned function is called. */
  listenKeys(onKey: (key: Key) => void): () => void;
}

const HISTORY_SIZE = 200;

/** The real terminal, built on Node's readline. */
export class NodeTerminal implements Terminal {
  readonly #input: NodeJS.ReadStream;
  readonly #output: NodeJS.WriteStream;
  #history: string[] = [];

  constructor(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout,
  ) {
    this.#input = input;
    this.#output = output;
    readline.emitKeypressEvents(input);
  }

  get columns(): number {
    return this.#output.columns ?? 80;
  }

  get interactive(): boolean {
    return Boolean(this.#input.isTTY && this.#output.isTTY);
  }

  write(text: string): void {
    this.#output.write(text);
  }

  /**
   * Reads one line with editing and ↑ history. A fresh readline interface is
   * used per line so raw key handling between prompts never fights with it.
   */
  readLine(prompt: string): Promise<LineResult> {
    return new Promise((resolve) => {
      const rl = readline.createInterface({
        input: this.#input,
        output: this.#output,
        terminal: this.interactive,
        history: [...this.#history],
        historySize: HISTORY_SIZE,
        removeHistoryDuplicates: true,
      });
      let settled = false;
      const finish = (result: LineResult) => {
        if (settled) return;
        settled = true;
        rl.close();
        resolve(result);
      };

      rl.on("history", (history: string[]) => {
        this.#history = [...history];
      });
      rl.on("line", (text) => finish({ kind: "line", text }));
      rl.on("SIGINT", () => {
        this.#output.write("\n");
        finish({ kind: "interrupt" });
      });
      rl.on("close", () => finish({ kind: "eof" }));

      rl.setPrompt(prompt);
      rl.prompt();
    });
  }

  readKey(): Promise<Key> {
    return new Promise((resolve) => {
      const stop = this.listenKeys((key) => {
        stop();
        resolve(key);
      });
    });
  }

  listenKeys(onKey: (key: Key) => void): () => void {
    const handler = (sequence: string | undefined, key: Partial<Key> | undefined) => {
      onKey({
        name: key?.name ?? sequence ?? "",
        ctrl: Boolean(key?.ctrl),
        sequence: sequence ?? "",
      });
    };
    if (this.#input.isTTY) this.#input.setRawMode(true);
    this.#input.on("keypress", handler);
    this.#input.resume();

    return () => {
      this.#input.off("keypress", handler);
      if (this.#input.isTTY) this.#input.setRawMode(false);
      this.#input.pause();
    };
  }
}
