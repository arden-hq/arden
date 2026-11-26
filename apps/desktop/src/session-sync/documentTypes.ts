import type { ValueTable } from "@/lib/valueTable";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { HistoryMessage, HistoryResponse } from "@arden-hq/protocol/chat";
import type { SessionRunState } from "@/session-sync/stateMachineTypes";
import { type CodeModeTrace } from "@/stores/code-mode";
import type { AnswerRetry } from "@/session-sync/answerRetry";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";

type ToolResultEvent = Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_RESULT" }>;

type ToolStartEvent = Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_START" }>;

type ToolProgressEvent = Extract<
  FramedChatProjectionEvent,
  { readonly type: "TOOL_CALL_PROGRESS" }
>;

type ToolExecution = (typeof HISTORY_TOOL_CALL_EXECUTION)[keyof typeof HISTORY_TOOL_CALL_EXECUTION];

type TranscriptEvent = Extract<
  FramedChatProjectionEvent,
  {
    readonly type:
      | "TEXT_MESSAGE_START"
      | "TEXT_MESSAGE_CONTENT"
      | "TEXT_MESSAGE_END"
      | "TEXT_MESSAGE_PHASE"
      | "REASONING_MESSAGE_START"
      | "REASONING_MESSAGE_CONTENT"
      | "REASONING_MESSAGE_END"
      | `TOOL_CALL_${string}`
      | "model_response_reset"
      | "final_text_superseded";
  }
>;

type SessionControlEvent = Extract<
  FramedChatProjectionEvent,
  {
    readonly type: "transcript_changed" | "stream_retry";
  }
>;

export type SessionSemanticEvent = Exclude<
  FramedChatProjectionEvent,
  TranscriptEvent | SessionControlEvent
>;

interface LivePartBase {
  readonly key: string;
  readonly turnId: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly retainedBytes: number;
}

export interface SessionTextPart extends LivePartBase {
  readonly kind: "text";
  readonly messageId: string;
  readonly content: string;
  readonly firstVisibleSequence: number | undefined;
  readonly startedAt: number;
  readonly endedAt: number | undefined;
  readonly phase: "commentary" | "final_answer" | undefined;
  readonly status: "streaming" | "complete";
}

export interface SessionReasoningPart extends LivePartBase {
  readonly kind: "reasoning";
  readonly messageId: string;
  readonly content: string;
  readonly firstVisibleSequence: number | undefined;
  readonly status: "streaming" | "complete";
}

export interface SessionToolPart extends LivePartBase {
  readonly kind: "tool";
  readonly toolCallId: string;
  readonly execution: ToolExecution;
  readonly name: string | undefined;
  readonly displayName: string | undefined;
  readonly displayTitle: string | undefined;
  readonly semanticKind: string | undefined;
  readonly arguments: string;
  readonly liveOutput: string;
  readonly liveOutputTruncated: boolean;
  readonly progress: string | undefined;
  readonly startEvent: ToolStartEvent | undefined;
  readonly progressEvent: ToolProgressEvent | undefined;
  readonly codeModeTrace: CodeModeTrace | undefined;
  readonly result: ToolResultEvent | undefined;
  readonly status: "running" | "waiting" | "ended" | "result";
}

export type SessionLivePart = SessionTextPart | SessionReasoningPart | SessionToolPart;

export const SESSION_LIVE_PART_STATUS: ValueTable<SessionLivePart["status"]> = {
  running: "running",
  result: "result",
  complete: "complete",
  waiting: "waiting",
  ended: "ended",
  streaming: "streaming"
};

export const SESSION_LIVE_PART_KIND: ValueTable<SessionLivePart["kind"]> = {
  text: "text",
  tool: "tool",
  reasoning: "reasoning"
};

export interface SessionDocumentLimits {
  readonly maxTransientBytes: number;
  readonly maxTransientEntries: number;
}

export interface SessionDocumentContent {
  readonly sessionId: string;
  readonly activeTurnId: string | null;
  readonly history: HistoryResponse;
  readonly liveParts: ReadonlyArray<SessionLivePart>;
  readonly semanticEvents: ReadonlyArray<SessionSemanticEvent>;
  readonly discardedMessageIds: ReadonlyArray<string>;
  readonly discardedToolCallIds: ReadonlyArray<string>;
  readonly answerRetry: AnswerRetry | undefined;
  readonly throughSequence: number;
  readonly transientBytes: number;
  readonly limits: SessionDocumentLimits;
}

export interface SessionDocumentSelection {
  readonly sessionId: string;
  readonly history: HistoryResponse;
  readonly messages: ReadonlyArray<HistoryMessage>;
  readonly liveParts: ReadonlyArray<SessionLivePart>;
  readonly discardedMessageIds: ReadonlyArray<string>;
  readonly discardedToolCallIds: ReadonlyArray<string>;
  readonly answerRetry: AnswerRetry | undefined;
  readonly semanticEvents: ReadonlyArray<SessionSemanticEvent>;
  readonly run: SessionRunState;
  readonly throughSequence: number;
}
