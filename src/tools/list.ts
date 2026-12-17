import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { plural } from "../util/text.ts";
import { optionalString } from "./args.ts";
import { guardPath } from "./guard.ts";
import type { Tool } from "./types.ts";

const MAX_ENTRIES = 300;

interface ListArgs {
  path: string;
}

function byFoldersThenName(a: Dirent, b: Dirent): number {
  if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export const listTool: Tool<ListArgs> = {
  name: "list_dir",
  description:
    "List the files and folders directly inside a project folder (not recursive). Folders end with '/'. Entries marked (locked) cannot be read.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Folder path relative to the project root. Defaults to the root.",
      },
    },
    additionalProperties: false,
  },
  lane: "free",
  verb: "list",

  parseArgs(raw) {
    return { path: optionalString(raw, "path") ?? "." };
  },

  async execute(args, context) {
    const guarded = await guardPath(args.path, "list", "listing", context);
    if (!guarded.ok) return guarded.result;

    const target = guarded.relative === "." ? "./" : `${guarded.relative}/`;
    let entries: Dirent[];
    try {
      entries = await readdir(guarded.absolute, { withFileTypes: true });
    } catch {
      return {
        content: `"${guarded.relative}" is not a folder. Use read_file for files.`,
        activity: { verb: "list", target: guarded.relative, detail: "not a folder" },
      };
    }

    entries.sort(byFoldersThenName);
    const lines = entries.slice(0, MAX_ENTRIES).map((entry) => {
      const relative = context.workspace.relative(path.join(guarded.absolute, entry.name));
      const name = entry.isDirectory() ? `${entry.name}/` : entry.name;
      return context.workspace.locks.isLocked(relative) ? `${name} (locked)` : name;
    });
    if (entries.length > MAX_ENTRIES) {
      lines.push(`... ${entries.length - MAX_ENTRIES} more entries not shown`);
    }

    const size = plural(entries.length, "item");
    context.outbox.record({ kind: "listing", label: target, size, status: "sent" });
    return {
      content: lines.length > 0 ? lines.join("\n") : "(empty folder)",
      activity: { verb: "list", target, detail: size },
    };
  },
};
