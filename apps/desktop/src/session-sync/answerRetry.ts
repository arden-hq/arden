import type { FramedChatProjectionEvent } from "@arden-hq/protocol";

export interface AnswerRetry {
  readonly state: "retrying" | "replaced";
  readonly runId: string;
  readonly sinceSequence: number;
  readonly messageIds: ReadonlyArray<string>;
}

export type AnswerRetryEvent = Extract<
  FramedChatProjectionEvent,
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

export function nextAnswerRetry(
  current: AnswerRetry | undefined,
  event: AnswerRetryEvent,
  sequence: number
): AnswerRetry | undefined {
  if (event.type === "final_text_superseded") {
    if (event.state === "retrying") {
      return {
        state: "retrying",
        runId: event.run_id,
        sinceSequence: sequence,
        messageIds: event.message_ids
      };
    }
    return current?.runId === event.run_id
      ? { ...current, state: "replaced", messageIds: event.message_ids }
      : {
          state: "replaced",
          runId: event.run_id,
          sinceSequence: sequence,
          messageIds: event.message_ids
        };
  }
  if (event.type === "RUN_STARTED") return undefined;
  if (event.type === "approval_needed" || event.type === "connection_needed") {
    return current?.state === "retrying" && current.runId === event.run_id ? undefined : current;
  }
  return current?.state === "retrying" ? undefined : current;
}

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
    (before?.state === "retrying" && after?.state !== "retrying")
  );
}
