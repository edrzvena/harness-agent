import { type ChatMessage, type ModelClient, ModelError, type ToolCall } from "../model/types.ts";
import type { ToolCallOutcome, ToolRegistry } from "../tools/registry.ts";
import type { Activity, ToolContext } from "../tools/types.ts";
import { type Approver, declineAll } from "./approval.ts";

export const DEFAULT_STEP_LIMIT = 25;

/** Events the UI renders while a turn runs. */
export type AgentEvent =
  | { type: "model_start" }
  | { type: "text"; delta: string }
  | { type: "activity"; activity: Activity; step: number; stepLimit: number };

/** How the UI takes part in a turn: it renders events and answers approval requests. */
export interface TurnHandlers {
  onEvent: (event: AgentEvent) => void;
  /** Defaults to declining everything. */
  approve?: Approver;
}

export interface TurnStats {
  /** Tool calls executed in this turn. */
  steps: number;
  tokens: number;
  /** File contents sent to the model in this turn. */
  filesSent: number;
}

/**
 * - `done`: the model gave its final answer.
 * - `step_limit`: the step budget ran out; call {@link Agent.resume} to grant more.
 * - `broken_tool_call`: the model failed to call a tool correctly twice in a row.
 */
export type TurnOutcome = {
  status: "done" | "step_limit" | "broken_tool_call";
  stats: TurnStats;
};

export interface AgentOptions {
  model: ModelClient;
  tools: ToolRegistry;
  toolContext: Omit<ToolContext, "signal" | "approve">;
  systemPrompt: string;
  stepLimit?: number;
}

const CANCELLED = "Not run: the user stopped this step.";
const STEP_LIMIT_REACHED = "Not run: the step limit for this task was reached.";

/**
 * The query loop: send the conversation to the model, run the tools it asks
 * for, send the results back, and repeat until it answers without tools.
 */
export class Agent {
  readonly stepLimit: number;
  readonly #options: AgentOptions;
  #messages: ChatMessage[];
  #stats: TurnStats = { steps: 0, tokens: 0, filesSent: 0 };
  #budgetEnd = 0;

  constructor(options: AgentOptions) {
    this.#options = options;
    this.stepLimit = options.stepLimit ?? DEFAULT_STEP_LIMIT;
    this.#messages = [{ role: "system", content: options.systemPrompt }];
  }

  get model(): ModelClient {
    return this.#options.model;
  }

  get messages(): readonly ChatMessage[] {
    return this.#messages;
  }

  /** Stats of the current (or last) turn, including after an error. */
  get turnStats(): TurnStats {
    return { ...this.#stats };
  }

  /** Starts a new turn with a user message. */
  async send(text: string, handlers: TurnHandlers, signal?: AbortSignal): Promise<TurnOutcome> {
    this.#messages.push({ role: "user", content: text });
    this.#stats = { steps: 0, tokens: 0, filesSent: 0 };
    this.#budgetEnd = this.stepLimit;
    return this.#loop(handlers, signal);
  }

  /**
   * Continues the current turn without a new user message: after a step
   * limit (grants another full budget) or after a model error (retries).
   */
  async resume(
    handlers: TurnHandlers,
    signal?: AbortSignal,
    options: { moreSteps: boolean } = { moreSteps: false },
  ): Promise<TurnOutcome> {
    if (options.moreSteps) this.#budgetEnd = this.#stats.steps + this.stepLimit;
    return this.#loop(handlers, signal);
  }

  /**
   * Tells the model about something that happened outside its tools, e.g. the
   * user undid one of its changes. Sent along with the next request.
   */
  addNote(text: string): void {
    this.#messages.push({ role: "user", content: `[qloop note] ${text}` });
  }

  /** Forgets the conversation, keeping only the system prompt. */
  clear(): void {
    this.#messages = this.#messages.slice(0, 1);
  }

  async #loop(handlers: TurnHandlers, signal?: AbortSignal): Promise<TurnOutcome> {
    const { onEvent } = handlers;
    let brokenInARow = 0;
    const outcome = (status: TurnOutcome["status"]): TurnOutcome => ({
      status,
      stats: { ...this.#stats },
    });

    while (true) {
      if (this.#stats.steps >= this.#budgetEnd) return outcome("step_limit");

      onEvent({ type: "model_start" });
      let response: Awaited<ReturnType<ModelClient["complete"]>>;
      try {
        response = await this.#options.model.complete(
          {
            messages: this.#messages,
            tools: this.#options.tools.definitions(),
            ...withSignal(signal),
          },
          (delta) => onEvent({ type: "text", delta }),
        );
      } catch (error) {
        // The provider rejected a malformed tool call: ask the model once more, silently.
        if (
          error instanceof ModelError &&
          error.kind === "broken_tool_call" &&
          brokenInARow === 0
        ) {
          brokenInARow++;
          continue;
        }
        if (error instanceof ModelError && error.kind === "broken_tool_call") {
          return outcome("broken_tool_call");
        }
        throw error;
      }

      this.#stats.tokens += response.tokens;

      // The provider's raw content is kept so it can be replayed unchanged.
      const raw = response.raw === undefined ? {} : { raw: response.raw };
      if (response.toolCalls.length === 0) {
        this.#messages.push({ role: "assistant", content: response.text, ...raw });
        return outcome("done");
      }

      this.#messages.push({
        role: "assistant",
        content: response.text,
        toolCalls: response.toolCalls,
        ...raw,
      });

      const result = await this.#runToolCalls(response.toolCalls, handlers, signal);
      if (result === "broken") {
        brokenInARow++;
        if (brokenInARow >= 2) return outcome("broken_tool_call");
      } else {
        brokenInARow = 0;
      }
      if (signal?.aborted) throw new ModelError("aborted", "stopped");
    }
  }

  /**
   * Runs every tool call from one model response. Each call gets exactly one
   * tool message back, so the history stays valid even when stopped midway.
   */
  async #runToolCalls(
    calls: readonly ToolCall[],
    handlers: TurnHandlers,
    signal?: AbortSignal,
  ): Promise<"ok" | "broken"> {
    const { onEvent, approve = declineAll } = handlers;
    let anyBroken = false;

    for (const call of calls) {
      if (signal?.aborted) {
        this.#pushToolResult(call, CANCELLED);
        continue;
      }
      if (this.#stats.steps >= this.#budgetEnd) {
        this.#pushToolResult(call, STEP_LIMIT_REACHED);
        continue;
      }

      let outcome: ToolCallOutcome;
      try {
        outcome = await this.#options.tools.call(call.name, call.arguments, {
          ...this.#options.toolContext,
          approve,
          ...withSignal(signal),
        });
      } catch (error) {
        if (!signal?.aborted) throw error;
        this.#pushToolResult(call, CANCELLED);
        continue;
      }

      if (outcome.kind === "broken") {
        anyBroken = true;
        this.#pushToolResult(call, `Error: ${outcome.reason}. Fix the call and try again.`, true);
        continue;
      }

      this.#stats.steps++;
      if (outcome.result.sentFile) this.#stats.filesSent++;
      this.#pushToolResult(call, outcome.result.content);
      onEvent({
        type: "activity",
        activity: outcome.result.activity,
        step: this.#stats.steps,
        stepLimit: this.#budgetEnd,
      });
    }

    return anyBroken ? "broken" : "ok";
  }

  #pushToolResult(call: ToolCall, content: string, isError = false): void {
    this.#messages.push({
      role: "tool",
      toolCallId: call.id,
      content,
      ...(isError ? { isError: true } : {}),
    });
  }
}

function withSignal(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal ? { signal } : {};
}
