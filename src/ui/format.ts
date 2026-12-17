import type { TurnStats } from "../core/agent.ts";
import type { ChangedFileSummary } from "../core/changes.ts";
import type { CommandRun } from "../core/commands.ts";
import type { OutboxEntry, OutboxSummary } from "../core/outbox.ts";
import type { Activity } from "../tools/types.ts";
import { plural, truncate } from "../util/text.ts";
import type { Theme } from "./theme.ts";

/** Pure formatting helpers. Every line qloop prints is built here. */

export const INDENT = "  ";
const VERB_WIDTH = 4;
const DETAIL_COLUMN = 38;
const MAX_TARGET_LENGTH = 48;
export const NARROW_COLUMNS = 60;

/** "850", "6.2k", "12k". */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  const thousands = tokens / 1000;
  return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}k`;
}

export interface HeaderInfo {
  version: string;
  folder: string;
  provider: string;
  lockedFiles: number;
}

/** `qloop 0.1 · ~/projects/app · claude · 3 files locked` */
export function formatHeader(info: HeaderInfo, theme: Theme): string {
  const locked = `${plural(info.lockedFiles, "file")} locked`;
  return `qloop ${info.version} ${theme.dim(`· ${info.folder} · ${info.provider} · ${locked}`)}`;
}

/**
 * `  read  src/App.tsx                     88 lines`
 * On narrow terminals the detail moves to its own line.
 */
export function formatActivity(activity: Activity, columns: number, theme: Theme): string {
  const verb = activity.verb.padEnd(VERB_WIDTH);
  const target = truncate(activity.target, MAX_TARGET_LENGTH);
  const detail = activity.blocked ? theme.red(activity.detail) : theme.dim(activity.detail);
  const left = `${INDENT}${verb}  ${target}`;

  const under = `${INDENT}${" ".repeat(VERB_WIDTH + 2)}`;
  const extra = (activity.extra ?? []).map(
    (line) => `\n${under}${theme.dim(truncate(line, Math.max(10, columns - under.length - 1)))}`,
  );
  if (columns < NARROW_COLUMNS) {
    return `${left}\n${under}${detail}${extra.join("")}`;
  }
  const gap = Math.max(2, DETAIL_COLUMN - left.length);
  return `${left}${" ".repeat(gap)}${detail}${extra.join("")}`;
}

/** `working · 4s · step 3 of 25 · esc to stop` */
export function formatStatus(seconds: number, step: number, stepLimit: number): string {
  return `${INDENT}working · ${seconds}s · step ${step} of ${stepLimit} · esc to stop`;
}

/** `4 steps · 6.2k tokens · 2 files sent` */
export function formatTurnSummary(stats: TurnStats, theme: Theme): string {
  const parts = [
    plural(stats.steps, "step"),
    `${formatTokens(stats.tokens)} tokens`,
    `${plural(stats.filesSent, "file")} sent`,
  ];
  return theme.dim(`${INDENT}${parts.join(" · ")}`);
}

/** "2 files, 1 search, 1 listing", or "nothing" when the session sent no content. */
export function describeSent(summary: OutboxSummary): string {
  const parts = [
    summary.files > 0 ? plural(summary.files, "file") : "",
    summary.outputs > 0 ? plural(summary.outputs, "output") : "",
    summary.searches > 0 ? plural(summary.searches, "search", "searches") : "",
    summary.listings > 0 ? plural(summary.listings, "listing") : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

function formatTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function outboxLabel(entry: OutboxEntry): string {
  switch (entry.kind) {
    case "search":
      return `search ${entry.label}`;
    case "listing":
      return `list ${entry.label}`;
    case "output":
      return `output of ${entry.label}`;
    case "file":
      return entry.label;
  }
}

/** The /outbox view: everything sent to the provider, plus blocked attempts. */
export function formatOutbox(
  entries: readonly OutboxEntry[],
  summary: OutboxSummary,
  provider: string,
  theme: Theme,
): string {
  const title = `${INDENT}sent to ${provider} this session`;
  const totals = theme.dim(describeSent(summary));
  if (entries.length === 0) {
    return `${title.padEnd(DETAIL_COLUMN)}${totals}`;
  }

  const lines = entries.map((entry) => {
    const left = `${INDENT}${formatTime(entry.time)}  ${truncate(outboxLabel(entry), MAX_TARGET_LENGTH)}`;
    const gap = " ".repeat(Math.max(2, DETAIL_COLUMN - left.length));
    const detail =
      entry.status === "sent"
        ? theme.dim(entry.size)
        : theme.red(`${entry.status === "locked" ? "locked" : "outside project"} · not sent`);
    return `${left}${gap}${detail}`;
  });
  return [`${title.padEnd(DETAIL_COLUMN)}${totals}`, "", ...lines].join("\n");
}

export interface SessionInfo {
  minutes: number;
  steps: number;
  changed: readonly ChangedFileSummary[];
  ran: ReadonlyArray<{ command: string; count: number }>;
  sent: OutboxSummary;
}

/**
 * Printed on /exit:
 *
 *   session · 12 min · 9 steps
 *
 *   changed  src/lib/sheets.ts          +2 −1
 *   ran      npm test                   2×
 *   sent     2 files, 1 output
 */
export function formatSessionSummary(info: SessionInfo, theme: Theme): string {
  const label = (name: string) => `${INDENT}${name.padEnd(9)}`;
  const row = (name: string, target: string, detail: string) => {
    const left = `${label(name)}${truncate(target, MAX_TARGET_LENGTH)}`;
    return `${left}${" ".repeat(Math.max(2, DETAIL_COLUMN - left.length))}${theme.dim(detail)}`;
  };

  const lines = [
    theme.dim(
      `${INDENT}session · ${info.minutes < 1 ? "<1" : info.minutes} min · ${plural(info.steps, "step")}`,
    ),
    "",
    ...info.changed.map((file, i) =>
      row(i === 0 ? "changed" : "", file.path, `+${file.added} −${file.removed}`),
    ),
    ...info.ran.map((run, i) => row(i === 0 ? "ran" : "", run.command, `${run.count}×`)),
    `${label("sent")}${describeSent(info.sent)}`,
  ];
  return lines.join("\n");
}

const COMMANDS: ReadonlyArray<[string, string]> = [
  ["/help", "this list"],
  ["/outbox", `everything sent to the model this session`],
  ["/locked", "show locked files · /locked add <pattern> to lock more"],
  ["/last", "full output of the last command"],
  ["/undo", "undo the last file change (command effects are not covered)"],
  ["/clear", "start a new conversation (the outbox is kept)"],
  ["/exit", "quit with a session summary"],
  ["esc", "stop the current step"],
  ["ctrl+c ×2", "force quit"],
  ["↑", "previous message"],
];

export function formatHelp(theme: Theme): string {
  const rows = COMMANDS.map(([name, text]) => `${INDENT}${name.padEnd(12)}${theme.dim(text)}`);
  return [
    ...rows,
    "",
    theme.dim(`${INDENT}Reading is free. Every file change and command is shown and asked first.`),
    theme.dim(`${INDENT}Locked files are never read or changed.`),
  ].join("\n");
}

export function formatLocked(
  builtIn: readonly string[],
  added: readonly string[],
  lockedFiles: number,
  theme: Theme,
): string {
  const lines = [
    `${INDENT}${plural(lockedFiles, "file")} locked in this project`,
    "",
    `${INDENT}built-in  ${theme.dim(builtIn.join("  "))}`,
  ];
  if (added.length > 0) lines.push(`${INDENT}added     ${added.join("  ")}`);
  lines.push("", theme.dim(`${INDENT}add more with /locked add <pattern>`));
  return lines.join("\n");
}

/** The /last view: the full output of the last command. */
export function formatLastOutput(run: CommandRun, theme: Theme): string {
  const status = run.stopped ? "stopped" : `exit ${run.exitCode ?? "?"}`;
  const seconds = (run.durationMs / 1000).toFixed(1);
  const body = run.output.trimEnd();
  return [
    `${INDENT}$ ${run.command} ${theme.dim(`· ${status} · ${seconds}s`)}`,
    "",
    body === "" ? theme.dim(`${INDENT}(no output)`) : body.replace(/^/gm, INDENT),
  ].join("\n");
}
