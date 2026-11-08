import type { ServerEvent } from "@arden-hq/protocol";

export interface AnswerRetry {
  readonly state: "retrying" | "replaced";
  readonly runId: string;
  readonly sinceSequence: number;
  readonly messageIds: ReadonlyArray<string>;
}

export type AnswerRetryEvent = Extract<
  ServerEvent,
  {
    readonly type:
      | "final_text_superseded"
      | "RUN_STARTED"
      | "RUN_FINISHED"
      | "run_cancelled"
      | "RUN_ERROR"
      | "approval_needed"
      | "connection_needed";
  }
>;

export function nextAnswerRetry(
  current: AnswerRetry | undefined,
  event: AnswerRetryEvent,
  sequence: number
): AnswerRetry | undefined {
  switch (event.type) {
    case "final_text_superseded":
      if (event.state === "retrying") {
        return {
          state: "retrying",
          runId: event.run_id,
          sinceSequence: sequence,
          messageIds: event.message_ids
        };
      }
      return current !== undefined && current.runId === event.run_id
        ? { ...current, state: "replaced", messageIds: event.message_ids }
        : {
            state: "replaced",
            runId: event.run_id,
            sinceSequence: sequence,
            messageIds: event.message_ids
          };
    case "RUN_STARTED":
      return undefined;
    case "RUN_FINISHED":
    case "run_cancelled":
    case "RUN_ERROR":
      return current?.state === "retrying" ? undefined : current;
    case "approval_needed":
    case "connection_needed":
      return current?.state === "retrying" && current.runId === event.run_id ? undefined : current;
  }
}

const PART_EVENT_TYPES: ReadonlySet<string> = new Set([
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TEXT_MESSAGE_PHASE",
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_END",
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_OUTPUT_DELTA",
  "TOOL_CALL_PROGRESS",
  "TOOL_CALL_WAITING",
  "TOOL_CALL_END",
  "TOOL_CALL_RESULT"
]);

export function holdsLiveEvent(
  retry: AnswerRetry | undefined,
  event: { readonly type: string; readonly seq?: number | undefined }
): boolean {
  return (
    retry?.state === "retrying" &&
    PART_EVENT_TYPES.has(event.type) &&
    event.seq !== undefined &&
    event.seq > retry.sinceSequence
  );
}

export function redrawsForRetry(
  before: AnswerRetry | undefined,
  after: AnswerRetry | undefined
): boolean {
  return (
    (after?.state === "retrying" && before?.state !== "retrying") ||
    releasesHeldParts(before, after)
  );
}

function releasesHeldParts(
  before: AnswerRetry | undefined,
  after: AnswerRetry | undefined
): boolean {
  if (after?.state === "replaced") return before?.state !== "replaced";
  return before?.state === "retrying" && after === undefined;
}

export function answerRetryPlacement(
  retry: AnswerRetry | undefined,
  part: { readonly kind: "text" | "reasoning" | "tool"; readonly firstSequence: number }
): "show" | "hold" | "replace" {
  if (retry === undefined || part.firstSequence <= retry.sinceSequence) return "show";
  if (retry.state === "retrying") return "hold";
  return part.kind === "text" ? "replace" : "show";
}
