import { spawn } from "node:child_process";

/** One command qloop ran after the user approved it. */
export interface CommandRun {
  command: string;
  /** Null when the process was stopped by a signal. */
  exitCode: number | null;
  durationMs: number;
  /** Combined stdout and stderr, possibly cut to the last part. */
  output: string;
  stopped: boolean;
}

/** Keeps the output of each command so /last can show it in full. */
export class CommandLog {
  readonly #runs: CommandRun[] = [];

  record(run: CommandRun): void {
    this.#runs.push(run);
  }

  get last(): CommandRun | undefined {
    return this.#runs.at(-1);
  }

  /** How many times each command ran, in first-run order. */
  summary(): Array<{ command: string; count: number }> {
    const counts = new Map<string, number>();
    for (const run of this.#runs) counts.set(run.command, (counts.get(run.command) ?? 0) + 1);
    return [...counts.entries()].map(([command, count]) => ({ command, count }));
  }
}

const MAX_OUTPUT_CHARS = 1_000_000;

/** Credentials that commands must never see. */
const HIDDEN_VARIABLES: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
]);
const KILL_GRACE_MS = 2000;

/**
 * Environment for commands: provider credentials and qloop settings are
 * removed, so a command like `env` cannot leak them into the conversation.
 */
export function commandEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env, NO_COLOR: "1", FORCE_COLOR: "0" };
  for (const key of Object.keys(clean)) {
    if (HIDDEN_VARIABLES.has(key) || key.startsWith("QLOOP_")) delete clean[key];
  }
  return clean;
}

/**
 * Runs a shell command in `cwd`. Esc (the abort signal) stops the whole
 * process group: first politely, then forcefully after a short grace period.
 */
export function runShellCommand(
  command: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<CommandRun> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: commandEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let output = "";
    let stopped = false;
    const append = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > MAX_OUTPUT_CHARS) output = output.slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const kill = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        if (process.platform === "win32") child.kill(sig);
        else process.kill(-child.pid, sig);
      } catch {
        // already exited
      }
    };
    let forceTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      stopped = true;
      kill("SIGTERM");
      forceTimer = setTimeout(() => kill("SIGKILL"), KILL_GRACE_MS);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();

    const finish = (exitCode: number | null) => {
      signal?.removeEventListener("abort", onAbort);
      if (forceTimer) clearTimeout(forceTimer);
      resolve({ command, exitCode, durationMs: Date.now() - startedAt, output, stopped });
    };
    child.on("error", (error) => {
      output += `${error.message}\n`;
      finish(127);
    });
    child.on("close", (code) => finish(code));
  });
}
