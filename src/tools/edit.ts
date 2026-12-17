import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { declinedMessage } from "../core/approval.ts";
import { diffLines } from "../core/diff.ts";
import { requireString, requireText } from "./args.ts";
import { guardPath } from "./guard.ts";
import { looksBinary } from "./read.ts";
import type { Tool, ToolContext, ToolResult } from "./types.ts";

const MAX_EDIT_BYTES = 512 * 1024;

/** Reads a file that may be edited. Returns an error result when it cannot be. */
async function readEditable(
  absolute: string,
  relative: string,
): Promise<{ ok: true; text: string } | { ok: false; result: ToolResult }> {
  const fail = (content: string, detail: string) => ({
    ok: false as const,
    result: { content, activity: { verb: "edit" as const, target: relative, detail } },
  });
  const info = await stat(absolute);
  if (info.isDirectory()) return fail(`"${relative}" is a folder, not a file.`, "is a folder");
  if (info.size > MAX_EDIT_BYTES) return fail(`"${relative}" is too large to edit.`, "too large");
  const buffer = await readFile(absolute);
  if (looksBinary(buffer)) return fail(`"${relative}" is a binary file.`, "binary");
  return { ok: true, text: buffer.toString("utf8") };
}

/**
 * Shows the change as a diff, asks the user, and applies it only on approval.
 * Every applied change is recorded so it can be undone.
 */
async function proposeChange(
  target: { absolute: string; relative: string },
  before: string | null,
  after: string,
  context: ToolContext,
): Promise<ToolResult> {
  const { relative, absolute } = target;
  if (before === after) {
    return {
      content: `No change: the new content of "${relative}" is identical to the current one.`,
      activity: { verb: "edit", target: relative, detail: "no change" },
    };
  }

  const diff = diffLines(before ?? "", after);
  const decision = await context.approve({
    kind: "edit",
    path: relative,
    diff,
    isNewFile: before === null,
  });

  if (decision.kind === "skip") {
    return {
      content: declinedMessage(`the change to "${relative}"`, decision.reason),
      activity: {
        verb: "edit",
        target: relative,
        detail: decision.reason ? "skipped with reason" : "skipped",
      },
    };
  }

  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, after);
  context.changes.record({
    path: relative,
    absolute,
    before,
    after,
    added: diff.added,
    removed: diff.removed,
  });

  const counts = `+${diff.added} −${diff.removed}`;
  return {
    content: `Applied the change to "${relative}" (${counts.replace("−", "-")}).`,
    activity: { verb: "edit", target: relative, detail: counts },
  };
}

interface EditArgs {
  path: string;
  oldText: string;
  newText: string;
}

export const editTool: Tool<EditArgs> = {
  name: "edit_file",
  description:
    "Replace one exact piece of text in an existing file. old_text must appear exactly once; include enough surrounding lines to make it unique. The user sees the diff and must approve it.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the project root." },
      old_text: { type: "string", description: "Exact text to replace, copied from the file." },
      new_text: { type: "string", description: "Replacement text." },
    },
    required: ["path", "old_text", "new_text"],
    additionalProperties: false,
  },
  lane: "ask",
  verb: "edit",

  parseArgs(raw) {
    return {
      path: requireString(raw, "path"),
      oldText: requireString(raw, "old_text"),
      newText: requireText(raw, "new_text"),
    };
  },

  async execute(args, context) {
    const guarded = await guardPath(args.path, "edit", "file", context);
    if (!guarded.ok) {
      return guarded.result.activity.detail === "not found"
        ? {
            ...guarded.result,
            content: `${guarded.result.content} Use write_file to create a new file.`,
          }
        : guarded.result;
    }

    const current = await readEditable(guarded.absolute, guarded.relative);
    if (!current.ok) return current.result;

    const occurrences = current.text.split(args.oldText).length - 1;
    if (occurrences !== 1) {
      return {
        content:
          occurrences === 0
            ? `old_text was not found in "${guarded.relative}". Read the file and copy the exact text, including whitespace.`
            : `old_text appears ${occurrences} times in "${guarded.relative}". Include more surrounding lines so it matches exactly once.`,
        activity: {
          verb: "edit",
          target: guarded.relative,
          detail: occurrences === 0 ? "no match" : "ambiguous match",
        },
      };
    }

    const after = current.text.replace(args.oldText, () => args.newText);
    return proposeChange(guarded, current.text, after, context);
  },
};

interface WriteArgs {
  path: string;
  content: string;
}

export const writeTool: Tool<WriteArgs> = {
  name: "write_file",
  description:
    "Create a new file, or replace the whole content of an existing one. Prefer edit_file for small changes. The user sees the diff and must approve it.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the project root." },
      content: { type: "string", description: "The complete file content." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  lane: "ask",
  verb: "edit",

  parseArgs(raw) {
    return { path: requireString(raw, "path"), content: requireText(raw, "content") };
  },

  async execute(args, context) {
    const guarded = await guardPath(args.path, "edit", "file", context, { allowMissing: true });
    if (!guarded.ok) return guarded.result;

    let before: string | null = null;
    if (guarded.exists) {
      const current = await readEditable(guarded.absolute, guarded.relative);
      if (!current.ok) return current.result;
      before = current.text;
    }
    return proposeChange(guarded, before, args.content, context);
  },
};
