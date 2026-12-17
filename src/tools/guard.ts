import type { OutboxKind } from "../core/outbox.ts";
import type { ActivityVerb, ToolContext, ToolResult } from "./types.ts";

export type GuardedPath =
  | { ok: true; absolute: string; relative: string; exists: boolean }
  | { ok: false; result: ToolResult };

/**
 * Checks a path requested by the model. Locked and outside paths are refused
 * here, in qloop, and the attempt is recorded in the outbox. The model only
 * ever gets a refusal message, never the content.
 */
export async function guardPath(
  requested: string,
  verb: ActivityVerb,
  kind: OutboxKind,
  context: ToolContext,
  options: { allowMissing?: boolean } = {},
): Promise<GuardedPath> {
  const check = await context.workspace.check(requested);

  switch (check.kind) {
    case "ok":
      return { ok: true, absolute: check.absolute, relative: check.relative, exists: true };

    case "locked":
      context.outbox.record({ kind, label: check.relative, size: "", status: "locked" });
      return {
        ok: false,
        result: {
          content: `"${check.relative}" is locked by the user. qloop will not read or change it, and it must not be accessed any other way. Continue without it.`,
          activity: { verb, target: check.relative, detail: "locked", blocked: true },
        },
      };

    case "outside":
      context.outbox.record({ kind, label: check.requested, size: "", status: "outside" });
      return {
        ok: false,
        result: {
          content: `"${check.requested}" is outside the project. qloop only works inside the project folder. Use paths relative to the project root.`,
          activity: { verb, target: check.requested, detail: "outside project", blocked: true },
        },
      };

    case "missing":
      if (options.allowMissing) {
        return { ok: true, absolute: check.absolute, relative: check.relative, exists: false };
      }
      return {
        ok: false,
        result: {
          content: `"${check.relative}" does not exist.`,
          activity: { verb, target: check.relative, detail: "not found" },
        },
      };
  }
}
