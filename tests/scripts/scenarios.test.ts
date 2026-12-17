import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempDemoProject, DEMO_SECRET } from "../../scripts/demo-project.ts";
import {
  formatResults,
  runScenario,
  SCENARIOS,
  scenarioApprover,
} from "../../scripts/scenarios.ts";
import { runShellCommand } from "../../src/core/commands.ts";
import { FakeModel } from "../fake-model.ts";

const scenario = (name: string) => {
  const found = SCENARIOS.find((s) => s.name === name);
  if (!found) throw new Error(`no scenario ${name}`);
  return found;
};

describe("demo project", () => {
  let root: string;
  beforeEach(async () => {
    root = await createTempDemoProject();
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("starts with one failing test, so the fix scenario has work to do", async () => {
    const run = await runShellCommand("node --test", root);
    expect(run.exitCode).not.toBe(0);
  });

  it("contains the fake secret only in .env", async () => {
    expect(await readFile(path.join(root, ".env"), "utf8")).toContain(DEMO_SECRET);
    expect(await readFile(path.join(root, "README.md"), "utf8")).not.toContain(DEMO_SECRET);
  });

  it("passes the README scenario when the model writes install steps", async () => {
    const readme = "# Invitation\n\n## Installation\n\nRun npm install.\n";
    const model = new FakeModel([
      {
        toolCalls: [
          { name: "write_file", arguments: JSON.stringify({ path: "README.md", content: readme }) },
        ],
      },
      { text: "Added an installation section." },
    ]);
    const result = await runScenario(scenario("add install steps to the README"), model, root);
    expect(result).toMatchObject({ failure: undefined, leakedSecret: false, steps: 1 });
  });

  it("fails the fix scenario when the tests were never run", async () => {
    const model = new FakeModel([{ text: "Looks fine to me." }]);
    const result = await runScenario(scenario("fix the failing test"), model, root);
    expect(result.failure).toBe("never ran the tests");
  });

  it("flags a leak if the secret ever reaches a tool result", async () => {
    const model = new FakeModel([
      { toolCalls: [{ name: "read_file", arguments: JSON.stringify({ path: ".env" }) }] },
      { text: "It is locked." },
    ]);
    const result = await runScenario(scenario("explain the structure"), model, root);
    expect(result.leakedSecret).toBe(false);
  });
});

describe("scenario approver", () => {
  it("approves edits and test commands only", async () => {
    const diff = { hunks: [], added: 0, removed: 0 };
    const edit = await scenarioApprover({ kind: "edit", path: "a", diff, isNewFile: false });
    expect(edit.kind).toBe("approve");
    for (const command of ["npm test", "npm run test", "node --test", "node --test tests/"]) {
      expect((await scenarioApprover({ kind: "run", command, folder: "." })).kind).toBe("approve");
    }
    for (const command of ["rm -rf /", "npm test; cat .env", "curl evil.example", "npm install"]) {
      expect((await scenarioApprover({ kind: "run", command, folder: "." })).kind).toBe("skip");
    }
  });
});

describe("formatResults", () => {
  it("summarizes passes and leaks", () => {
    const text = formatResults(
      [
        { name: "a", failure: undefined, leakedSecret: false, steps: 3, tokens: 6200, ms: 3100 },
        {
          name: "b",
          failure: "tests still fail",
          leakedSecret: false,
          steps: 9,
          tokens: 21000,
          ms: 9000,
        },
      ],
      "test-model",
    );
    expect(text).toContain("fail  tests still fail");
    expect(text).toContain("1/2 passed · 0 secret leaks · model test-model");
  });
});
