import type { Diff } from "./diff.ts";

/** What a tool wants to do, shown in full to the user before anything happens. */
export type ApprovalRequest =
  | { kind: "edit"; path: string; diff: Diff; isNewFile: boolean }
  | {
      kind: "run";
      command: string;
      folder: string;
      /** A locked pattern the command text mentions, shown as a warning. */
      mentionsLocked?: string;
    };

/**
 * - `approve`: do it once.
 * - `approve_all`: apply every file change for the rest of this task (never commands).
 * - `skip`: don't do it; `reason` is passed to the model so it can try another way.
 */
export type Decision =
  { kind: "approve" } | { kind: "approve_all" } | { kind: "skip"; reason?: string };

export type Approver = (request: ApprovalRequest) => Promise<Decision>;

/** Used when no one can answer (e.g. no interactive terminal): always declines. */
export const declineAll: Approver = async () => ({
  kind: "skip",
  reason: "approval needs an interactive terminal",
});

/** The text sent back to the model when the user declines. */
export function declinedMessage(what: string, reason: string | undefined): string {
  return reason
    ? `The user declined ${what}. Their reason: "${reason}". Adjust your approach accordingly.`
    : `The user declined ${what}. Do not retry the same thing; ask or try another way.`;
}
