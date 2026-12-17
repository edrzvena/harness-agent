import type { Key, Terminal } from "./terminal.ts";

/**
 * Keyboard handling while a turn runs. One listener owns the keys:
 * - esc stops the current step (aborts the signal),
 * - ctrl+c does the same and reports it, so twice in a row can quit,
 * - when a question is pending, the next key answers it instead.
 */
export class TurnInput {
  readonly #terminal: Terminal;
  readonly #onInterrupt: () => void;
  #controller = new AbortController();
  #pending: ((key: Key | undefined) => void) | undefined;
  #stopListening: (() => void) | undefined;

  constructor(terminal: Terminal, onInterrupt: () => void) {
    this.#terminal = terminal;
    this.#onInterrupt = onInterrupt;
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** A fresh signal for the next attempt (after a stop, retry or continue). */
  renewSignal(): AbortSignal {
    this.#controller = new AbortController();
    return this.#controller.signal;
  }

  abort(): void {
    this.#controller.abort();
  }

  start(): void {
    if (!this.#terminal.interactive || this.#stopListening) return;
    this.#stopListening = this.#terminal.listenKeys((key) => this.#handle(key));
  }

  stop(): void {
    this.#stopListening?.();
    this.#stopListening = undefined;
    this.#answer(undefined);
  }

  /** Waits for one key. Resolves undefined when there is no interactive terminal. */
  nextKey(): Promise<Key | undefined> {
    if (!this.#terminal.interactive) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.#pending = resolve;
    });
  }

  /** Reads a line of text (e.g. a reason), pausing key handling meanwhile. */
  async readText(prompt: string): Promise<string | undefined> {
    this.stop();
    try {
      const result = await this.#terminal.readLine(prompt);
      return result.kind === "line" ? result.text : undefined;
    } finally {
      this.start();
    }
  }

  #handle(key: Key): void {
    if (key.ctrl && key.name === "c") {
      this.#onInterrupt();
      this.abort();
      this.#answer({ name: "escape", ctrl: false, sequence: "" });
      return;
    }
    if (this.#pending) {
      this.#answer(key);
    } else if (key.name === "escape") {
      this.abort();
    }
  }

  #answer(key: Key | undefined): void {
    const resolve = this.#pending;
    this.#pending = undefined;
    resolve?.(key);
  }
}
