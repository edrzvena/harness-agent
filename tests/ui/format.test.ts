import { describe, expect, it } from "vitest";
import { Outbox } from "../../src/core/outbox.ts";
import {
  formatActivity,
  formatHeader,
  formatOutbox,
  formatSessionSummary,
  formatStatus,
  formatTokens,
  formatTurnSummary,
} from "../../src/ui/format.ts";
import { plainTheme } from "../../src/ui/theme.ts";

describe("format", () => {
  it("formats token counts compactly", () => {
    expect(formatTokens(850)).toBe("850");
    expect(formatTokens(6200)).toBe("6.2k");
    expect(formatTokens(12_400)).toBe("12k");
  });

  it("formats the header on one line", () => {
    const header = formatHeader(
      { version: "0.1", folder: "~/projects/app", provider: "claude", lockedFiles: 3 },
      plainTheme,
    );
    expect(header).toBe("qloop 0.1 · ~/projects/app · claude · 3 files locked");
  });

  it("aligns activity details in a right column", () => {
    const line = formatActivity(
      { verb: "read", target: "src/App.tsx", detail: "88 lines" },
      100,
      plainTheme,
    );
    expect(line).toBe(`  read  src/App.tsx${" ".repeat(19)}88 lines`);
  });

  it("moves the detail to its own line on narrow terminals", () => {
    const line = formatActivity(
      { verb: "list", target: "src/", detail: "14 items" },
      50,
      plainTheme,
    );
    expect(line).toBe("  list  src/\n        14 items");
  });

  it("keeps blocked states readable without color", () => {
    const line = formatActivity(
      { verb: "read", target: ".env", detail: "locked", blocked: true },
      100,
      plainTheme,
    );
    expect(line).toContain("locked");
  });

  it("formats the status and turn summary lines", () => {
    expect(formatStatus(4, 3, 25)).toBe("  working · 4s · step 3 of 25 · esc to stop");
    expect(formatTurnSummary({ steps: 4, tokens: 6200, filesSent: 2 }, plainTheme)).toBe(
      "  4 steps · 6.2k tokens · 2 files sent",
    );
  });

  it("lists outbox entries with blocked attempts marked as not sent", () => {
    const outbox = new Outbox(() => new Date("2026-12-17T10:42:00"));
    outbox.record({ kind: "file", label: "src/a.ts", size: "88 lines", status: "sent" });
    outbox.record({ kind: "file", label: ".env", size: "", status: "locked" });
    const view = formatOutbox(outbox.entries, outbox.summary(), "claude", plainTheme);

    expect(view).toContain("sent to claude this session");
    expect(view).toContain("1 file");
    expect(view).toMatch(/10:42 {2}src\/a\.ts +88 lines/);
    expect(view).toMatch(/10:42 {2}\.env +locked · not sent/);
  });

  it("summarizes the session on exit", () => {
    const summary = formatSessionSummary(
      {
        minutes: 0,
        steps: 9,
        changed: [],
        ran: [],
        sent: { files: 2, listings: 0, searches: 1, outputs: 0, blocked: 1 },
      },
      plainTheme,
    );
    expect(summary).toBe("  session · <1 min · 9 steps\n\n  sent     2 files, 1 search");
  });

  it("lists changed files and commands run in the session summary", () => {
    const summary = formatSessionSummary(
      {
        minutes: 12,
        steps: 9,
        changed: [
          { path: "src/lib/sheets.ts", added: 2, removed: 1 },
          { path: "README.md", added: 8, removed: 0 },
        ],
        ran: [{ command: "npm test", count: 2 }],
        sent: { files: 2, listings: 0, searches: 0, outputs: 1, blocked: 0 },
      },
      plainTheme,
    );
    expect(summary.split("\n")).toEqual([
      "  session · 12 min · 9 steps",
      "",
      "  changed  src/lib/sheets.ts          +2 −1",
      "           README.md                  +8 −0",
      "  ran      npm test                   2×",
      "  sent     2 files, 1 output",
    ]);
  });
});
