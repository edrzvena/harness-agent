import { describe, expect, it } from "vitest";
import { diffLines } from "../../src/core/diff.ts";
import { formatApprovalBox } from "../../src/ui/approval-box.ts";
import { plainTheme } from "../../src/ui/theme.ts";

describe("formatApprovalBox", () => {
  it("shows the path, counts, numbered diff and edit keys inside a box", () => {
    const diff = diffLines("const a = 1;\nfetch(url);\n", "const a = 1;\nawait fetch(url);\n");
    const box = formatApprovalBox(
      { kind: "edit", path: "src/sheets.ts", diff, isNewFile: false },
      70,
      plainTheme,
    );
    const lines = box.split("\n");

    expect(lines[0]).toBe("  edit  src/sheets.ts");
    expect(lines[1]).toMatch(/^ {2}┌─+┐$/);
    expect(box).toMatch(/│ src\/sheets\.ts +\+1 −1 │/);
    expect(box).toContain("│ 1   const a = 1;");
    expect(box).toContain("│ 2 − fetch(url);");
    expect(box).toContain("│ 2 + await fetch(url);");
    expect(box).toContain("y apply   n skip   r skip + reason   a apply all");
    // Every row has the same visible width, so the box never breaks.
    const widths = new Set(lines.slice(1).map((line) => line.length));
    expect(widths.size).toBe(1);
  });

  it("shows the exact command and folder, without an apply-all option", () => {
    const box = formatApprovalBox(
      { kind: "run", command: "npm test", folder: "~/projects/app" },
      70,
      plainTheme,
    );
    expect(box).toContain("│ $ npm test");
    expect(box).toContain("in ~/projects/app");
    expect(box).toContain("y run once   n skip   r skip + reason");
    expect(box).not.toContain("apply all");
  });

  it("warns when a command mentions a locked file", () => {
    const box = formatApprovalBox(
      { kind: "run", command: "cat .env", folder: "~/app", mentionsLocked: ".env" },
      70,
      plainTheme,
    );
    expect(box).toContain("mentions a locked file (.env)");
  });

  it("cuts long lines instead of wrapping on narrow terminals", () => {
    const diff = diffLines("", `${"x".repeat(200)}\n`);
    const box = formatApprovalBox(
      { kind: "edit", path: "a.txt", diff, isNewFile: true },
      40,
      plainTheme,
    );
    for (const line of box.split("\n").slice(1)) expect(line.length).toBeLessThanOrEqual(40);
  });
});
