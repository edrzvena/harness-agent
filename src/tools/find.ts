import { readFile, stat } from "node:fs/promises";
import { walkFiles } from "../core/walk.ts";
import { plural } from "../util/text.ts";
import { optionalBoolean, optionalString, requireString } from "./args.ts";
import { guardPath } from "./guard.ts";
import { looksBinary } from "./read.ts";
import { type Tool, ToolInputError } from "./types.ts";

const MAX_MATCHES = 100;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE_LENGTH = 200;

interface FindArgs {
  query: string;
  path: string;
  regex: boolean;
  caseSensitive: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMatcher(args: FindArgs): RegExp {
  const source = args.regex ? args.query : escapeRegExp(args.query);
  try {
    return new RegExp(source, args.caseSensitive ? "" : "i");
  } catch (error) {
    throw new ToolInputError(`invalid regular expression: ${(error as Error).message}`);
  }
}

function truncate(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > MAX_LINE_LENGTH ? `${trimmed.slice(0, MAX_LINE_LENGTH)}…` : trimmed;
}

export const findTool: Tool<FindArgs> = {
  name: "search",
  description:
    "Search text across project files (recursive). Returns matching lines as 'path:line: text'. Locked files, dependencies and build folders are skipped.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text to search for." },
      path: {
        type: "string",
        description: "Folder or file to search in, relative to the project root. Default root.",
      },
      regex: {
        type: "boolean",
        description: "Treat query as a regular expression. Default false.",
      },
      case_sensitive: { type: "boolean", description: "Match case exactly. Default false." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  lane: "free",
  verb: "find",

  parseArgs(raw) {
    const args: FindArgs = {
      query: requireString(raw, "query"),
      path: optionalString(raw, "path") ?? ".",
      regex: optionalBoolean(raw, "regex") ?? false,
      caseSensitive: optionalBoolean(raw, "case_sensitive") ?? false,
    };
    buildMatcher(args); // validate the pattern up front
    return args;
  },

  async execute(args, context) {
    const target = `"${args.query}"`;
    const guarded = await guardPath(args.path, "find", "search", context);
    if (!guarded.ok) return guarded.result;

    const matcher = buildMatcher(args);
    const matches: string[] = [];
    const filesWithMatches = new Set<string>();
    let truncated = false;

    const info = await stat(guarded.absolute);
    const files = info.isDirectory()
      ? walkFiles(context.workspace, guarded.absolute, context.signal)
      : singleFile(guarded.absolute, guarded.relative);

    for await (const file of files) {
      if (file.locked) continue;
      const fileInfo = await stat(file.absolute);
      if (fileInfo.size > MAX_FILE_BYTES) continue;
      const buffer = await readFile(file.absolute);
      if (looksBinary(buffer)) continue;

      const lines = buffer.toString("utf8").split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        if (!matcher.test(line)) continue;
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          break;
        }
        matches.push(`${file.relative}:${index + 1}: ${truncate(line)}`);
        filesWithMatches.add(file.relative);
      }
      if (truncated) break;
    }

    const size =
      matches.length === 0
        ? "no matches"
        : `${plural(matches.length, "match", "matches")} in ${plural(filesWithMatches.size, "file")}`;
    context.outbox.record({ kind: "search", label: target, size, status: "sent" });

    if (truncated) matches.push(`... stopped after ${MAX_MATCHES} matches; narrow the search`);
    return {
      content: matches.length > 0 ? matches.join("\n") : "No matches.",
      activity: { verb: "find", target, detail: size },
    };
  },
};

async function* singleFile(absolute: string, relative: string) {
  yield { absolute, relative, locked: false };
}
