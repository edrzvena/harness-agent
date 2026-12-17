/** One line in a diff. Line numbers are 1-based; added lines have no old number. */
export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface Diff {
  /** Groups of nearby changes with surrounding context lines. */
  hunks: DiffLine[][];
  added: number;
  removed: number;
}

/** Above this many cells the LCS table is skipped and the block is replaced whole. */
const MAX_LCS_CELLS = 4_000_000;

/** Splits text into lines, ignoring a single trailing newline. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

type Op = { kind: DiffLine["kind"]; text: string };

/** Longest-common-subsequence diff of two line arrays. */
function lcsOps(a: readonly string[], b: readonly string[]): Op[] {
  if (a.length * b.length > MAX_LCS_CELLS) {
    return [
      ...a.map((text) => ({ kind: "remove" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  // table[i][j] = LCS length of a[i:] and b[j:], stored flat.
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: "context", text: a[i] as string });
      i++;
      j++;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      ops.push({ kind: "remove", text: a[i++] as string });
    } else {
      ops.push({ kind: "add", text: b[j++] as string });
    }
  }
  while (i < a.length) ops.push({ kind: "remove", text: a[i++] as string });
  while (j < b.length) ops.push({ kind: "add", text: b[j++] as string });
  return ops;
}

function allOps(before: readonly string[], after: readonly string[]): Op[] {
  // Trim the common prefix and suffix first: most edits touch a few lines.
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }

  const context = (lines: readonly string[]) =>
    lines.map((text) => ({ kind: "context" as const, text }));
  return [
    ...context(before.slice(0, start)),
    ...lcsOps(before.slice(start, endBefore), after.slice(start, endAfter)),
    ...context(before.slice(endBefore)),
  ];
}

function numbered(ops: readonly Op[]): DiffLine[] {
  let oldLine = 1;
  let newLine = 1;
  return ops.map((op) => {
    if (op.kind === "add") return { ...op, newLine: newLine++ };
    if (op.kind === "remove") return { ...op, oldLine: oldLine++ };
    return { ...op, oldLine: oldLine++, newLine: newLine++ };
  });
}

/** Line diff between two texts, grouped into hunks with `context` lines around changes. */
export function diffLines(before: string, after: string, context = 2): Diff {
  const lines = numbered(allOps(splitLines(before), splitLines(after)));
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "remove").length;

  // Mark every line within `context` of a change, then cut runs of marked lines into hunks.
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    const from = Math.max(0, index - context);
    const to = Math.min(lines.length - 1, index + context);
    for (let k = from; k <= to; k++) keep[k] = true;
  });

  const hunks: DiffLine[][] = [];
  let current: DiffLine[] = [];
  lines.forEach((line, index) => {
    if (keep[index]) {
      current.push(line);
    } else if (current.length > 0) {
      hunks.push(current);
      current = [];
    }
  });
  if (current.length > 0) hunks.push(current);

  return { hunks, added, removed };
}
