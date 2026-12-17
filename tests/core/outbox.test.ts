import { describe, expect, it } from "vitest";
import { Outbox } from "../../src/core/outbox.ts";

describe("Outbox", () => {
  it("timestamps each entry", () => {
    const fixed = new Date("2026-12-17T10:42:00");
    const outbox = new Outbox(() => fixed);
    outbox.record({ kind: "file", label: "src/a.ts", size: "10 lines", status: "sent" });
    expect(outbox.entries[0]?.time).toBe(fixed);
  });

  it("summarizes sent content and blocked attempts", () => {
    const outbox = new Outbox();
    outbox.record({ kind: "file", label: "a.ts", size: "1 line", status: "sent" });
    outbox.record({ kind: "file", label: "b.ts", size: "2 lines", status: "sent" });
    outbox.record({ kind: "search", label: '"x"', size: "1 match", status: "sent" });
    outbox.record({ kind: "file", label: ".env", size: "", status: "locked" });
    outbox.record({ kind: "file", label: "../x", size: "", status: "outside" });

    expect(outbox.summary()).toEqual({
      files: 2,
      listings: 0,
      searches: 1,
      outputs: 0,
      blocked: 2,
    });
  });

  it("summarizes from a given index", () => {
    const outbox = new Outbox();
    outbox.record({ kind: "file", label: "a.ts", size: "1 line", status: "sent" });
    outbox.record({ kind: "listing", label: ".", size: "3 items", status: "sent" });
    expect(outbox.summary(1)).toMatchObject({ files: 0, listings: 1 });
  });
});
