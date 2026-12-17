import type { TurnStats } from "../core/agent.ts";
import type { Activity } from "../tools/types.ts";
import { AnswerWriter } from "./answer-writer.ts";
import { formatActivity, formatStatus, formatTurnSummary } from "./format.ts";
import type { Terminal } from "./terminal.ts";
import type { Theme } from "./theme.ts";

const CLEAR_LINE = "\r\x1b[2K";

type Block = "none" | "activity" | "answer";

/**
 * Renders one turn: activity lines, the streamed answer, a single status line
 * that updates in place, and the step summary. It also keeps one blank line
 * between blocks so the layout stays predictable.
 */
export class TurnScreen {
  readonly #terminal: Terminal;
  readonly #theme: Theme;
  readonly #startedAt = Date.now();
  #block: Block = "none";
  #answer: AnswerWriter | undefined;
  #step = 0;
  #stepLimit: number;
  #statusVisible = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(terminal: Terminal, theme: Theme, stepLimit: number) {
    this.#terminal = terminal;
    this.#theme = theme;
    this.#stepLimit = stepLimit;
  }

  /** The model is working: show the status line (only between blocks). */
  working(): void {
    this.#endAnswer();
    this.#showStatus();
    if (!this.#timer && this.#terminal.interactive) {
      this.#timer = setInterval(() => {
        if (this.#statusVisible) this.#showStatus();
      }, 1000);
    }
  }

  activity(activity: Activity, step: number, stepLimit: number): void {
    this.#step = step;
    this.#stepLimit = stepLimit;
    this.#hideStatus();
    this.#endAnswer();
    this.#startBlock("activity");
    this.#terminal.write(`${formatActivity(activity, this.#terminal.columns, this.#theme)}\n`);
    this.#showStatus();
  }

  text(delta: string): void {
    this.#hideStatus();
    if (!this.#answer) {
      this.#startBlock("answer");
      this.#answer = new AnswerWriter((t) => this.#terminal.write(t), this.#terminal.columns);
    }
    this.#answer.push(delta);
  }

  /** Prints a one-line notice such as an error or a question, in its own block. */
  notice(line: string): void {
    this.#hideStatus();
    this.#endAnswer();
    this.#terminal.write(`\n${line}\n`);
    this.#block = "none";
  }

  /** Replaces the status line with a custom one, e.g. a rate-limit countdown. */
  status(line: string): void {
    this.#endAnswer();
    this.#terminal.write(`${CLEAR_LINE}${line}`);
    this.#statusVisible = this.#terminal.interactive;
    if (!this.#terminal.interactive) this.#terminal.write("\n");
  }

  /** Ends the turn, printing the step summary. */
  finish(stats: TurnStats | undefined): void {
    this.stop();
    this.#endAnswer();
    // A turn that failed before doing anything has nothing worth summarizing.
    if (stats && (stats.steps > 0 || stats.tokens > 0)) {
      this.#terminal.write(`\n${formatTurnSummary(stats, this.#theme)}\n`);
    }
  }

  /** Stops the timer and clears the status line. Safe to call twice. */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#hideStatus();
  }

  #startBlock(block: Exclude<Block, "none">): void {
    if (this.#block !== block) this.#terminal.write("\n");
    this.#block = block;
  }

  #endAnswer(): void {
    if (!this.#answer) return;
    this.#answer.finish();
    this.#answer = undefined;
  }

  #showStatus(): void {
    if (!this.#terminal.interactive) return;
    const seconds = Math.floor((Date.now() - this.#startedAt) / 1000);
    // The step being worked on is the one after the last finished step.
    const line = formatStatus(seconds, Math.min(this.#step + 1, this.#stepLimit), this.#stepLimit);
    this.#terminal.write(`${CLEAR_LINE}${this.#theme.dim(line)}`);
    this.#statusVisible = true;
  }

  #hideStatus(): void {
    if (!this.#statusVisible) return;
    this.#terminal.write(CLEAR_LINE);
    this.#statusVisible = false;
  }
}
