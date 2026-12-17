import type { Approver } from "../core/approval.ts";
import type { ChangeLog } from "../core/changes.ts";
import type { CommandLog } from "../core/commands.ts";
import type { Outbox } from "../core/outbox.ts";
import type { Workspace } from "../core/workspace.ts";

/** Short verbs shown in the left column of the activity log. */
export type ActivityVerb = "list" | "read" | "find" | "edit" | "run";

/**
 * One line in the activity log, e.g. `read  src/App.tsx   88 lines`.
 * `blocked` lines are shown in red (locked or outside the project).
 */
export interface Activity {
  verb: ActivityVerb;
  target: string;
  detail: string;
  blocked?: boolean;
  /** Extra dim lines shown under the activity, e.g. the end of a command's output. */
  extra?: string[];
}

export interface ToolContext {
  workspace: Workspace;
  outbox: Outbox;
  changes: ChangeLog;
  commands: CommandLog;
  /** Asks the user. Every tool in the `ask` lane must call this before acting. */
  approve: Approver;
  signal?: AbortSignal;
}

export interface ToolResult {
  /** Text sent back to the model as the tool result. */
  content: string;
  /** What the user sees. */
  activity: Activity;
  /** True when a file's content was sent to the model (counted per turn). */
  sentFile?: boolean;
}

/** A JSON Schema object describing a tool's arguments. */
export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, { type: string; description: string }>;
  required?: string[];
  additionalProperties?: boolean;
}

/**
 * Permission lane, decided by qloop and never by the model.
 * - `free`: runs immediately (read-only).
 * - `ask`: needs the user's approval first.
 */
export type Lane = "free" | "ask";

export interface Tool<Args = unknown> {
  name: string;
  description: string;
  parameters: JsonSchemaObject;
  lane: Lane;
  /** Verb shown in the activity log for this tool. */
  verb: ActivityVerb;
  /** Validates raw arguments from the model. Throws ToolInputError if invalid. */
  parseArgs(raw: Record<string, unknown>): Args;
  execute(args: Args, context: ToolContext): Promise<ToolResult>;
}

/** The model sent arguments that do not fit the tool's schema. */
export class ToolInputError extends Error {
  override name = "ToolInputError";
}
