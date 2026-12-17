import { editTool, writeTool } from "./edit.ts";
import { findTool } from "./find.ts";
import { listTool } from "./list.ts";
import { readTool } from "./read.ts";
import { runTool } from "./run.ts";
import {
  type JsonSchemaObject,
  type Tool,
  type ToolContext,
  ToolInputError,
  type ToolResult,
} from "./types.ts";

/** Provider-neutral tool definition; each model client converts it to its own format. */
export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchemaObject };
}

/**
 * - `ok`: the tool ran (even if it refused, e.g. a locked file).
 * - `broken`: the model sent an unknown tool name or malformed arguments.
 */
export type ToolCallOutcome =
  { kind: "ok"; result: ToolResult } | { kind: "broken"; reason: string };

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text === "" ? "{}" : text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export class ToolRegistry {
  readonly #tools = new Map<string, Tool>();

  constructor(tools: readonly Tool[]) {
    for (const tool of tools) this.#tools.set(tool.name, tool);
  }

  definitions(): ToolDefinition[] {
    return [...this.#tools.values()].map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }

  async call(name: string, rawArguments: string, context: ToolContext): Promise<ToolCallOutcome> {
    const tool = this.#tools.get(name);
    if (!tool) {
      return { kind: "broken", reason: `unknown tool "${name}"` };
    }

    const raw = parseJsonObject(rawArguments);
    if (!raw) {
      return { kind: "broken", reason: `arguments for ${name} are not a JSON object` };
    }

    let args: unknown;
    try {
      args = tool.parseArgs(raw);
    } catch (error) {
      if (error instanceof ToolInputError) {
        return { kind: "broken", reason: `invalid arguments for ${name}: ${error.message}` };
      }
      throw error;
    }

    try {
      return { kind: "ok", result: await tool.execute(args, context) };
    } catch (error) {
      // Stopping is not a tool failure; let the caller handle it.
      if (context.signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return {
        kind: "ok",
        result: {
          content: `Error: ${message}`,
          activity: { verb: tool.verb, target: name, detail: "failed", blocked: true },
        },
      };
    }
  }
}

/** Read-only tools: they run without asking. */
export const READ_TOOLS: readonly Tool[] = [listTool, readTool, findTool] as Tool[];

/** Tools that change something: each one asks the user first. */
export const CHANGE_TOOLS: readonly Tool[] = [editTool, writeTool, runTool] as Tool[];

/** Every tool available in a session. */
export function createDefaultRegistry(): ToolRegistry {
  return new ToolRegistry([...READ_TOOLS, ...CHANGE_TOOLS]);
}
