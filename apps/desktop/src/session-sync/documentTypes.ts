import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { HistoryResponse } from "@arden-hq/protocol/chat";
import type { SessionRunState } from "@/session-sync/stateMachineTypes";
import type { AnswerRetry } from "@/session-sync/answerRetry";
import type { UiMessage } from "@/stores/message-types";
import type { LiveTranscriptState } from "@/stores/live-transcript";

type SessionUpdatedEvent = Extract<FramedChatProjectionEvent, { readonly type: "session_updated" }>;

export interface SessionDocumentLimits {
  readonly maxTransientBytes: number;
  readonly maxTransientEntries: number;
}

export interface SessionDocumentContent {
  readonly sessionId: string;
  readonly activeTurnId: string | null;
  readonly history: HistoryResponse;
  readonly live: LiveTranscriptState;
  readonly answerRetry: AnswerRetry | undefined;
  readonly heldRetryEvents: ReadonlyArray<FramedChatProjectionEvent>;
  readonly preRetryTextIds: ReadonlySet<string>;
  readonly compacting: boolean;
  readonly readingRunId: string | null;
  readonly semanticEvents: ReadonlyArray<FramedChatProjectionEvent>;
  readonly sessionUpdated: SessionUpdatedEvent | undefined;
  readonly hasUnresolvedLiveTurnShell: boolean;
  readonly throughSequence: number;
  readonly limits: SessionDocumentLimits;
}

export interface SessionDocumentSelection {
  readonly sessionId: string;
  readonly history: HistoryResponse;
  readonly items: ReadonlyArray<UiMessage>;
  readonly activeActivityId: string | null;
  readonly answerRetry: AnswerRetry | undefined;
  readonly semanticEvents: ReadonlyArray<FramedChatProjectionEvent>;
  readonly compacting: boolean;
  readonly readingMessage: boolean;
  readonly run: SessionRunState;
  readonly throughSequence: number;
}
