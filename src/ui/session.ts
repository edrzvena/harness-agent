import type { Agent, AgentEvent, TurnHandlers, TurnOutcome } from "../core/agent.ts";
import { type ApprovalRequest, type Decision, declineAll } from "../core/approval.ts";
import type { ChangeLog } from "../core/changes.ts";
import type { CommandLog } from "../core/commands.ts";
import type { Outbox } from "../core/outbox.ts";
import { countLockedFiles } from "../core/walk.ts";
import type { Workspace } from "../core/workspace.ts";
import { ModelError } from "../model/types.ts";
import { plural, truncate } from "../util/text.ts";
import { formatApprovalBox, formatUndoBox } from "./approval-box.ts";
import {
  formatHeader,
  formatHelp,
  formatLastOutput,
  formatLocked,
  formatOutbox,
  formatSessionSummary,
  type HeaderInfo,
  INDENT,
} from "./format.ts";
import { TurnScreen } from "./screen.ts";
import type { Terminal } from "./terminal.ts";
import type { Theme } from "./theme.ts";
import { TurnInput } from "./turn-input.ts";

const PROMPT = "› ";
const DOUBLE_PRESS_MS = 2000;

export interface SessionOptions {
  terminal: Terminal;
  theme: Theme;
  agent: Agent;
  outbox: Outbox;
  workspace: Workspace;
  changes: ChangeLog;
  commands: CommandLog;
  header: Omit<HeaderInfo, "lockedFiles">;
  lockedFiles: number;
  now?: () => number;
}

/** What to do after a failed or paused turn. */
type NextStep = "retry" | "continue" | "stop";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new ModelError("aborted", "stopped"));
      },
      { once: true },
    );
  });
}

/** First line of an error message, shortened so errors stay one sentence. */
function firstLine(message: string): string {
  return truncate(message.split("\n")[0] ?? "", 120);
}

/**
 * The interactive loop: read a line, run a slash command or an agent turn,
 * render it, repeat. All terminal access goes through {@link Terminal}.
 */
export class Session {
  readonly #o: SessionOptions;
  readonly #now: () => number;
  readonly #startedAt: number;
  #lockedFiles: number;
  #totalSteps = 0;
  #lastInterrupt = Number.NEGATIVE_INFINITY;
  #exitCode: number | undefined;

  constructor(options: SessionOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#startedAt = this.#now();
    this.#lockedFiles = options.lockedFiles;
  }

  /** Runs until the user exits. Returns the process exit code. */
  async run(): Promise<number> {
    const { terminal, theme } = this.#o;
    terminal.write(
      `${formatHeader({ ...this.#o.header, lockedFiles: this.#lockedFiles }, theme)}\n\n`,
    );

    while (this.#exitCode === undefined) {
      const input = await terminal.readLine(PROMPT);

      if (input.kind === "eof") {
        this.#printSessionSummary();
        return 0;
      }
      if (input.kind === "interrupt") {
        if (this.#interruptTwice()) return 130;
        terminal.write(`${theme.dim(`${INDENT}press ctrl+c again to exit`)}\n`);
        continue;
      }

      const text = input.text.trim();
      if (text === "") continue;
      if (text.startsWith("/")) {
        await this.#runCommand(text);
      } else {
        await this.#runTurn(text);
      }
    }
    return this.#exitCode;
  }

  /** Records a ctrl+c and reports whether it was the second one in a row. */
  #interruptTwice(): boolean {
    const now = this.#now();
    const twice = now - this.#lastInterrupt < DOUBLE_PRESS_MS;
    this.#lastInterrupt = now;
    return twice;
  }

  // ---------------------------------------------------------------- commands

  async #runCommand(text: string): Promise<void> {
    const { terminal, theme, outbox, agent, workspace } = this.#o;
    const [name = "", ...args] = text.slice(1).split(/\s+/);
    const print = (block: string) => terminal.write(`${block}\n\n`);

    switch (name) {
      case "help":
        print(formatHelp(theme));
        return;
      case "outbox":
        print(formatOutbox(outbox.entries, outbox.summary(), agent.model.provider, theme));
        return;
      case "locked":
        if (args[0] === "add" && args[1]) {
          const added = workspace.locks.add(args[1]);
          this.#lockedFiles = await countLockedFiles(workspace);
          print(
            added
              ? `${INDENT}locked ${args[1]} ${theme.dim(`· ${this.#lockedFiles} files locked`)}`
              : theme.dim(`${INDENT}${args[1]} is already locked`),
          );
          return;
        }
        print(
          formatLocked(workspace.locks.builtIn, workspace.locks.added, this.#lockedFiles, theme),
        );
        return;
      case "last": {
        const last = this.#o.commands.last;
        print(
          last
            ? formatLastOutput(last, theme)
            : theme.dim(`${INDENT}no command has run this session`),
        );
        return;
      }
      case "undo":
        await this.#undo();
        return;
      case "clear":
        agent.clear();
        print(theme.dim(`${INDENT}new conversation · outbox kept`));
        return;
      case "exit":
      case "quit":
        this.#printSessionSummary();
        this.#exitCode = 0;
        return;
      default:
        print(`${INDENT}unknown command /${name} ${theme.dim("· /help lists commands")}`);
    }
  }

  /** Shows the reverse diff of the last file change and restores it on y. */
  async #undo(): Promise<void> {
    const { terminal, theme, changes, agent } = this.#o;
    const preview = await changes.previewUndo();
    if (!preview) {
      terminal.write(
        `${theme.dim(`${INDENT}nothing to undo · undo covers file changes made by qloop`)}\n\n`,
      );
      return;
    }
    terminal.write(
      `${formatUndoBox(preview.change.path, preview.diff, terminal.columns, theme)}\n`,
    );
    if (!terminal.interactive) {
      terminal.write(`${theme.dim(`${INDENT}undo needs an interactive terminal`)}\n\n`);
      return;
    }

    let key = await terminal.readKey();
    while (!["y", "n", "escape"].includes(key.name) && !(key.ctrl && key.name === "c")) {
      key = await terminal.readKey();
    }
    if (key.name !== "y") {
      terminal.write(`${theme.dim(`${INDENT}kept`)}\n\n`);
      return;
    }

    const change = await changes.undoLast();
    if (!change) return;
    const what = change.before === null ? "deleted (it was a new file)" : "restored";
    terminal.write(`\n${INDENT}undo  ${change.path}  ${theme.dim(what)}\n\n`);
    agent.addNote(
      change.before === null
        ? `The user undid your creation of "${change.path}"; the file no longer exists.`
        : `The user undid your last change to "${change.path}"; it is back to its previous content.`,
    );
  }

  #printSessionSummary(): void {
    const minutes = Math.round((this.#now() - this.#startedAt) / 60_000);
    const summary = formatSessionSummary(
      {
        minutes,
        steps: this.#totalSteps,
        changed: this.#o.changes.summary(),
        ran: this.#o.commands.summary(),
        sent: this.#o.outbox.summary(),
      },
      this.#o.theme,
    );
    this.#o.terminal.write(`${summary}\n`);
  }

  // ---------------------------------------------------------------- turns

  async #runTurn(text: string): Promise<void> {
    const { terminal, theme, agent } = this.#o;
    const screen = new TurnScreen(terminal, theme, agent.stepLimit);
    const input = new TurnInput(terminal, () => {
      if (this.#interruptTwice()) this.#exitCode = 130;
    });
    // "a" (apply all) lasts for this task only: it is reset by the next message.
    const turn = { applyAllEdits: false };
    const handlers: TurnHandlers = {
      onEvent: (event: AgentEvent) => {
        if (event.type === "model_start") screen.working();
        else if (event.type === "text") screen.text(event.delta);
        else screen.activity(event.activity, event.step, event.stepLimit);
      },
      approve: (request) => this.#approve(request, screen, input, turn),
    };

    let attempt = () => agent.send(text, handlers, input.signal);
    let rateLimitRetried = false;
    input.start();

    try {
      while (true) {
        let next: NextStep;
        try {
          const outcome = await attempt();
          next = await this.#afterOutcome(outcome, screen, input);
          if (next === "continue") {
            input.renewSignal();
            attempt = () => agent.resume(handlers, input.signal, { moreSteps: true });
            continue;
          }
        } catch (error) {
          screen.stop();
          if (error instanceof ModelError && error.kind === "rate_limit" && !rateLimitRetried) {
            rateLimitRetried = true;
            next = await this.#countdown(
              error.message,
              error.retryAfterSeconds ?? 10,
              screen,
              input.renewSignal(),
            );
          } else {
            next = await this.#explainError(error, screen, input);
          }
        }

        if (next !== "retry") break;
        input.renewSignal();
        attempt = () => agent.resume(handlers, input.signal);
      }
    } finally {
      input.stop();
      const stats = agent.turnStats;
      this.#totalSteps += stats.steps;
      screen.finish(stats);
    }
  }

  /** Shows the approval box and waits for a deliberate key. Enter does nothing. */
  async #approve(
    request: ApprovalRequest,
    screen: TurnScreen,
    input: TurnInput,
    turn: { applyAllEdits: boolean },
  ): Promise<Decision> {
    const { terminal, theme } = this.#o;
    if (request.kind === "edit" && turn.applyAllEdits) return { kind: "approve" };
    if (!terminal.interactive) return declineAll(request);

    screen.stop();
    screen.notice(formatApprovalBox(request, terminal.columns, theme));
    while (true) {
      const key = await input.nextKey();
      if (!key || key.name === "escape") {
        input.abort();
        return { kind: "skip" };
      }
      switch (key.name) {
        case "y":
          return { kind: "approve" };
        case "n":
          return { kind: "skip" };
        case "r": {
          const reason = (await input.readText(`${INDENT}reason: `))?.trim();
          return reason ? { kind: "skip", reason } : { kind: "skip" };
        }
        case "a":
          if (request.kind !== "edit") break; // commands are always asked one by one
          turn.applyAllEdits = true;
          return { kind: "approve_all" };
      }
    }
  }

  async #afterOutcome(
    outcome: TurnOutcome,
    screen: TurnScreen,
    input: TurnInput,
  ): Promise<NextStep> {
    const { theme } = this.#o;
    if (outcome.status === "step_limit") {
      screen.notice(
        theme.amber(
          `${INDENT}${plural(outcome.stats.steps, "step")} used · c to continue, s to stop`,
        ),
      );
      const key = await input.nextKey();
      return key?.name === "c" ? "continue" : "stop";
    }
    if (outcome.status === "broken_tool_call") {
      screen.notice(
        theme.red(`${INDENT}the model sent a broken tool call ${theme.dim("· try rephrasing")}`),
      );
    }
    return "stop";
  }

  async #countdown(
    reason: string,
    seconds: number,
    screen: TurnScreen,
    signal: AbortSignal,
  ): Promise<NextStep> {
    const { theme } = this.#o;
    try {
      for (let left = seconds; left > 0; left--) {
        screen.status(theme.dim(`${INDENT}${reason} · retrying in ${left}s · esc to cancel`));
        await sleep(1000, signal);
      }
      return "retry";
    } catch {
      screen.notice(theme.dim(`${INDENT}stopped`));
      return "stop";
    }
  }

  async #explainError(error: unknown, screen: TurnScreen, input: TurnInput): Promise<NextStep> {
    const { theme } = this.#o;
    const { displayName, keyVariable } = this.#o.agent.model;
    if (!(error instanceof ModelError)) {
      const message = error instanceof Error ? error.message : String(error);
      screen.notice(theme.red(`${INDENT}unexpected error: ${message}`));
      return "stop";
    }

    switch (error.kind) {
      case "aborted":
        screen.notice(theme.dim(`${INDENT}stopped`));
        return "stop";
      case "auth":
        screen.notice(theme.red(`${INDENT}${displayName} rejected the key. Check ${keyVariable}.`));
        this.#exitCode = 1;
        return "stop";
      case "rate_limit":
      case "connection": {
        screen.notice(theme.amber(`${INDENT}${error.message} · r to retry, any other key to stop`));
        const key = await input.nextKey();
        return key?.name === "r" ? "retry" : "stop";
      }
      case "broken_tool_call":
        screen.notice(
          theme.red(`${INDENT}the model sent a broken tool call ${theme.dim("· try rephrasing")}`),
        );
        return "stop";
      case "refused":
        screen.notice(
          theme.red(
            `${INDENT}${displayName} declined this request ${theme.dim("· try rephrasing")}`,
          ),
        );
        return "stop";
      case "other":
        screen.notice(
          theme.red(
            `${INDENT}${displayName} returned an error: ${firstLine(error.message)} ${theme.dim("· try again")}`,
          ),
        );
        return "stop";
    }
  }
}
