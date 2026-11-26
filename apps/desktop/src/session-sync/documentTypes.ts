import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { HistoryMessage, HistoryResponse } from "@arden-hq/protocol/chat";
import type { SessionRunState } from "@/session-sync/stateMachineTypes";
import type { AnswerRetry } from "@/session-sync/answerRetry";

export interface SessionDocumentLimits {
  readonly maxTransientBytes: number;
  readonly maxTransientEntries: number;
}

export interface SessionDocumentContent {
  readonly sessionId: string;
  readonly activeTurnId: string | null;
  readonly history: HistoryResponse;
  readonly events: ReadonlyArray<FramedChatProjectionEvent>;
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
  readonly events: ReadonlyArray<FramedChatProjectionEvent>;
  readonly discardedMessageIds: ReadonlyArray<string>;
  readonly discardedToolCallIds: ReadonlyArray<string>;
  readonly answerRetry: AnswerRetry | undefined;
  readonly run: SessionRunState;
  readonly throughSequence: number;
}
