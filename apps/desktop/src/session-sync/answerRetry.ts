import type { FramedChatProjectionEvent } from "@arden-hq/protocol";

import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { type SessionLivePart, SESSION_LIVE_PART_KIND } from "@/session-sync/documentTypes";

export interface AnswerRetry {
  readonly state: AnswerRetryState;
  readonly runId: string;
  readonly sinceSequence: number;
  readonly messageIds: ReadonlyArray<string>;
}

export const ANSWER_RETRY_STATE = { retrying: "retrying", replaced: "replaced" } as const;
type AnswerRetryState = (typeof ANSWER_RETRY_STATE)[keyof typeof ANSWER_RETRY_STATE];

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

export function nextAnswerRetry(
  current: AnswerRetry | undefined,
  event: AnswerRetryEvent,
  sequence: number
): AnswerRetry | undefined {
  switch (event.type) {
    case SERVER_EVENT_TYPE.finalTextSuperseded:
      if (event.state === ANSWER_RETRY_STATE.retrying) {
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
    case SERVER_EVENT_TYPE.RUN_STARTED:
      return undefined;
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
      return current?.state === ANSWER_RETRY_STATE.retrying ? undefined : current;
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.connectionNeeded:
      return current?.state === ANSWER_RETRY_STATE.retrying && current.runId === event.run_id
        ? undefined
        : current;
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
    retry?.state === ANSWER_RETRY_STATE.retrying &&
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
    (after?.state === ANSWER_RETRY_STATE.retrying &&
      before?.state !== ANSWER_RETRY_STATE.retrying) ||
    releasesHeldParts(before, after)
  );
}

function releasesHeldParts(
  before: AnswerRetry | undefined,
  after: AnswerRetry | undefined
): boolean {
  if (after?.state === ANSWER_RETRY_STATE.replaced)
    return before?.state !== ANSWER_RETRY_STATE.replaced;
  return before?.state === ANSWER_RETRY_STATE.retrying && after === undefined;
}

export const ANSWER_RETRY_PLACEMENT = { show: "show", hold: "hold", replace: "replace" } as const;
type AnswerRetryPlacement = (typeof ANSWER_RETRY_PLACEMENT)[keyof typeof ANSWER_RETRY_PLACEMENT];

export function answerRetryPlacement(
  retry: AnswerRetry | undefined,
  part: Pick<SessionLivePart, "kind" | "firstSequence">
): AnswerRetryPlacement {
  if (retry === undefined || part.firstSequence <= retry.sinceSequence) return "show";
  if (retry.state === ANSWER_RETRY_STATE.retrying) return "hold";
  return part.kind === SESSION_LIVE_PART_KIND.text ? "replace" : "show";
}
