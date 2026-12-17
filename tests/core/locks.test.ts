import { describe, expect, it } from "vitest";
import { LockList } from "../../src/core/locks.ts";

describe("LockList", () => {
  const locks = new LockList();

  it.each([
    ".env",
    ".env.local",
    "apps/web/.env.production",
    "config/prod.env",
    "certs/server.pem",
    "deploy/id_rsa",
    "deploy/id_ed25519.pub",
    ".npmrc",
    "gcp/my-service-account-prod.json",
    ".aws/credentials",
    "nested/.aws/config",
    ".git",
    ".git/config",
    ".git/objects/ab/cdef",
  ])("locks %s", (file) => {
    expect(locks.isLocked(file)).toBe(true);
  });

  it.each([
    "src/App.tsx",
    "README.md",
    "src/env.ts",
    "environment.md",
    "src/keyboard.ts",
    ".gitignore",
    "package.json",
  ])("does not lock %s", (file) => {
    expect(locks.isLocked(file)).toBe(false);
  });

  it("reports which pattern matched", () => {
    expect(locks.match("app/.env")).toBe(".env");
  });

  it("locks everything inside a locked folder", () => {
    const custom = new LockList(["secrets"]);
    expect(custom.isLocked("secrets/db.txt")).toBe(true);
  });

  it("accepts user patterns but never duplicates or empties", () => {
    const list = new LockList();
    expect(list.add("private/**")).toBe(true);
    expect(list.add("private/**")).toBe(false);
    expect(list.add("  ")).toBe(false);
    expect(list.add(".env")).toBe(false);
    expect(list.isLocked("private/notes.md")).toBe(true);
    expect(list.added).toEqual(["private/**"]);
  });
});
