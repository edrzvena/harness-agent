import type { ApprovalRequest } from "../core/approval.ts";
import type { Diff, DiffLine } from "../core/diff.ts";
import { truncate } from "../util/text.ts";
import { INDENT } from "./format.ts";
import type { Theme } from "./theme.ts";

/** A row inside the box: plain text (for width math) plus how to color it. */
interface Row {
  text: string;
  color?: (text: string) => string;
}

const MIN_INNER = 30;
const MAX_INNER = 96;

/** Key hints for each kind of request. Commands never get "apply all". */
export const EDIT_KEYS = "y apply   n skip   r skip + reason   a apply all";
export const RUN_KEYS = "y run once   n skip   r skip + reason";

function innerWidth(columns: number): number {
  return Math.max(MIN_INNER, Math.min(MAX_INNER, columns - INDENT.length - 4));
}

function diffRows(diff: Diff, theme: Theme): Row[] {
  const width = String(
    Math.max(0, ...diff.hunks.flat().map((line) => line.newLine ?? line.oldLine ?? 0)),
  ).length;

  const row = (line: DiffLine): Row => {
    const number = String(line.kind === "remove" ? line.oldLine : line.newLine).padStart(width);
    const mark = line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " ";
    const text = ` ${number} ${mark} ${line.text}`;
    if (line.kind === "add") return { text, color: theme.green };
    if (line.kind === "remove") return { text, color: theme.red };
    return { text };
  };

  return diff.hunks.flatMap((hunk, index) => [
    ...(index > 0 ? [{ text: ` ${" ".repeat(width)}   ⋯`, color: theme.dim }] : []),
    ...hunk.map(row),
  ]);
}

/** Title row with right-aligned +/− counts, a blank line, then the numbered diff. */
function diffBlock(title: string, diff: Diff, inner: number, theme: Theme): Row[] {
  const counts = `+${diff.added} −${diff.removed}`;
  const shown = truncate(title, inner - counts.length - 4);
  const gap = Math.max(2, inner - 2 - shown.length - counts.length);
  return [{ text: ` ${shown}${" ".repeat(gap)}${counts}` }, { text: "" }, ...diffRows(diff, theme)];
}

function requestRows(request: ApprovalRequest, inner: number, theme: Theme): Row[] {
  if (request.kind === "edit") {
    const title = request.isNewFile ? `${request.path} (new file)` : request.path;
    return [
      ...diffBlock(title, request.diff, inner, theme),
      { text: "" },
      { text: ` ${EDIT_KEYS}`, color: theme.amber },
    ];
  }

  const rows: Row[] = [
    { text: ` $ ${request.command}` },
    { text: `   in ${request.folder}`, color: theme.dim },
  ];
  if (request.mentionsLocked) {
    rows.push({ text: ` mentions a locked file (${request.mentionsLocked})`, color: theme.red });
  }
  rows.push({ text: "" }, { text: ` ${RUN_KEYS}`, color: theme.amber });
  return rows;
}

/** Draws the box: a verb line, then rows cut (never wrapped) to fit the terminal. */
function drawBox(
  heading: string,
  rows: Row[],
  inner: number,
  columns: number,
  theme: Theme,
): string {
  const border = (text: string) => theme.amber(text);
  const body = rows.map((row) => {
    const text = truncate(row.text, inner);
    const padded = text + " ".repeat(Math.max(0, inner - text.length));
    return `${INDENT}${border("│")}${row.color ? row.color(padded) : padded}${border("│")}`;
  });
  return [
    `${INDENT}${truncate(heading, columns - INDENT.length - 1)}`,
    `${INDENT}${border(`┌${"─".repeat(inner)}┐`)}`,
    ...body,
    `${INDENT}${border(`└${"─".repeat(inner)}┘`)}`,
  ].join("\n");
}

/**
 * The approval prompt: the only boxed element in qloop. It shows the full
 * diff or the exact command, then the keys.
 */
export function formatApprovalBox(request: ApprovalRequest, columns: number, theme: Theme): string {
  const inner = innerWidth(columns);
  const heading = request.kind === "edit" ? `edit  ${request.path}` : `run   ${request.command}`;
  return drawBox(heading, requestRows(request, inner, theme), inner, columns, theme);
}

export const UNDO_KEYS = "y undo   n keep";

/** The /undo prompt: the reverse diff that would be applied, then the keys. */
export function formatUndoBox(path: string, diff: Diff, columns: number, theme: Theme): string {
  const inner = innerWidth(columns);
  const rows = [
    ...diffBlock(path, diff, inner, theme),
    { text: "" },
    { text: ` ${UNDO_KEYS}`, color: theme.amber },
  ];
  return drawBox(`undo  ${path}`, rows, inner, columns, theme);
}
