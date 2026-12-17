import { describe, expect, it } from "vitest";
import { diffLines, splitLines } from "../../src/core/diff.ts";

const lines = (count: number, prefix = "line") =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n");

describe("splitLines", () => {
  it("ignores one trailing newline and handles CRLF", () => {
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("")).toEqual([]);
  });
});

describe("diffLines", () => {
  it("reports no hunks for identical text", () => {
    expect(diffLines("a\nb\n", "a\nb\n")).toEqual({ hunks: [], added: 0, removed: 0 });
  });

  it("shows a replaced line with context and line numbers", () => {
    const before = "a\nb\nc\nd\ne\nf\n";
    const after = "a\nb\nc\nD\nD2\ne\nf\n";
    const diff = diffLines(before, after);

    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.hunks).toEqual([
      [
        { kind: "context", text: "b", oldLine: 2, newLine: 2 },
        { kind: "context", text: "c", oldLine: 3, newLine: 3 },
        { kind: "remove", text: "d", oldLine: 4 },
        { kind: "add", text: "D", newLine: 4 },
        { kind: "add", text: "D2", newLine: 5 },
        { kind: "context", text: "e", oldLine: 5, newLine: 6 },
        { kind: "context", text: "f", oldLine: 6, newLine: 7 },
      ],
    ]);
  });

  it("splits distant changes into separate hunks", () => {
    const before = lines(20);
    const after = before.replace("line 2\n", "LINE 2\n").replace("line 18\n", "LINE 18\n");
    const diff = diffLines(before, after);
    expect(diff.hunks).toHaveLength(2);
    expect(diff.added).toBe(2);
  });

  it("treats a new file as all additions", () => {
    const diff = diffLines("", "x\ny\n");
    expect(diff).toMatchObject({ added: 2, removed: 0 });
    expect(diff.hunks[0]?.map((line) => line.kind)).toEqual(["add", "add"]);
  });

  it("finds a minimal diff when lines move", () => {
    const diff = diffLines("a\nb\nc\nd\n", "a\nc\nd\nb\n");
    expect(diff.added + diff.removed).toBe(2);
  });
});
