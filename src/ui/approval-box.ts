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

function requestRows(request: ApprovalRequest, inner: number, theme: Theme): Row[] {
  if (request.kind === "edit") {
    const counts = `+${request.diff.added} −${request.diff.removed}`;
    const title = request.isNewFile ? `${request.path} (new file)` : request.path;
    const gap = Math.max(2, inner - 2 - title.length - counts.length);
    return [
      { text: ` ${truncate(title, inner - counts.length - 3)}${" ".repeat(gap)}${counts}` },
      { text: "" },
      ...diffRows(request.diff, theme),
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

/**
 * The approval prompt: the only boxed element in qloop. It shows the full
 * diff or the exact command, then the keys. Long lines are cut, never wrapped,
 * so the box stays intact on narrow terminals.
 */
export function formatApprovalBox(request: ApprovalRequest, columns: number, theme: Theme): string {
  const inner = innerWidth(columns);
  const border = (text: string) => theme.amber(text);
  const rows = requestRows(request, inner, theme).map((row) => {
    const text = truncate(row.text, inner);
    const padded = text + " ".repeat(Math.max(0, inner - text.length));
    return `${INDENT}${border("│")}${row.color ? row.color(padded) : padded}${border("│")}`;
  });

  const verb = request.kind === "edit" ? "edit" : "run ";
  const target = request.kind === "edit" ? request.path : request.command;
  return [
    `${INDENT}${verb}  ${truncate(target, columns - 10)}`,
    `${INDENT}${border(`┌${"─".repeat(inner)}┐`)}`,
    ...rows,
    `${INDENT}${border(`└${"─".repeat(inner)}┘`)}`,
  ].join("\n");
}
