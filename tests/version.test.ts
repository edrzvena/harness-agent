import { describe, expect, it } from "vitest";
import { SHORT_VERSION, VERSION } from "../src/version.ts";

describe("version", () => {
  it("reads the version from package.json", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("derives a short major.minor version", () => {
    expect(SHORT_VERSION).toBe(VERSION.split(".").slice(0, 2).join("."));
  });
});
