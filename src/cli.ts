#!/usr/bin/env node
import path from "node:path";
import { loadEnvFile, readConfig } from "./config.ts";
import { Agent } from "./core/agent.ts";
import { ChangeLog } from "./core/changes.ts";
import { CommandLog } from "./core/commands.ts";
import { LockList } from "./core/locks.ts";
import { Outbox } from "./core/outbox.ts";
import { buildSystemPrompt } from "./core/prompt.ts";
import { countLockedFiles } from "./core/walk.ts";
import { looksLikeNonProjectFolder, Workspace } from "./core/workspace.ts";
import { ClaudeModelClient } from "./model/claude.ts";
import { createDefaultRegistry } from "./tools/registry.ts";
import { INDENT } from "./ui/format.ts";
import { Session } from "./ui/session.ts";
import { NodeTerminal, type Terminal } from "./ui/terminal.ts";
import { createTheme, shouldUseColor, type Theme } from "./ui/theme.ts";
import { SHORT_VERSION, VERSION } from "./version.ts";

const USAGE = `usage: qloop [--version] [--help]

Run qloop inside a project folder. It needs ANTHROPIC_API_KEY, set in your shell or
in the .env file next to qloop's package.json. Optional: QLOOP_MODEL picks another
Claude model, QLOOP_EFFORT sets the reasoning effort (low, medium, high, xhigh, max).`;

/** Asks before working in a folder that is clearly not a project. Default is no. */
async function confirmFolder(folder: string, terminal: Terminal, theme: Theme): Promise<boolean> {
  if (!looksLikeNonProjectFolder(folder)) return true;
  terminal.write(theme.amber(`this looks like your home folder, not a project · continue? y/n `));
  if (!terminal.interactive) {
    terminal.write("\n");
    return false;
  }
  const key = await terminal.readKey();
  terminal.write("\n");
  return key.name === "y";
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  loadEnvFile();
  const config = readConfig();
  if (!config.apiKey) {
    process.stderr.write(
      "qloop needs a Claude API key. Set ANTHROPIC_API_KEY in qloop's .env or your shell, then run qloop again.\n",
    );
    return 1;
  }

  const terminal = new NodeTerminal();
  const theme = createTheme(shouldUseColor(Boolean(process.stdout.isTTY)));
  const folder = process.cwd();
  if (!(await confirmFolder(folder, terminal, theme))) return 0;

  const workspace = await Workspace.open(folder, new LockList());
  const outbox = new Outbox();
  const changes = new ChangeLog();
  const commands = new CommandLog();
  const model = new ClaudeModelClient({
    apiKey: config.apiKey,
    model: config.model,
    effort: config.effort,
  });
  const agent = new Agent({
    model,
    tools: createDefaultRegistry(),
    toolContext: { workspace, outbox, changes, commands },
    systemPrompt: buildSystemPrompt({
      projectName: path.basename(workspace.root),
      canChangeFiles: true,
    }),
  });

  const session = new Session({
    terminal,
    theme,
    agent,
    outbox,
    workspace,
    changes,
    commands,
    header: { version: SHORT_VERSION, folder: workspace.displayPath(), provider: model.provider },
    lockedFiles: await countLockedFiles(workspace),
  });
  return session.run();
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${INDENT}qloop stopped: ${message}\n`);
    process.exit(1);
  },
);
