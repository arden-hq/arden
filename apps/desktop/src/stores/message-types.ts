import {
  TRANSCRIPT_ROLE,
  type TranscriptActivityRow,
  type TranscriptAssistantRow,
  type TranscriptAutomationRow,
  type TranscriptErrorRow,
  type TranscriptReasoningRow,
  type TranscriptRow,
  type TranscriptStatusRow,
  type TranscriptTodoList,
  type TranscriptTodoRow,
  type TranscriptTurnMeta,
  type TranscriptUiImage,
  type TranscriptUserRow,
  type TranscriptWorkAuthority
} from "@arden-hq/protocol/chat";

export type TodoListState = TranscriptTodoList;

export interface SessionTodo extends TodoListState {
  edited: boolean;
}

export interface TurnWorkState {
  authorityBefore: TranscriptWorkAuthority;
  ids: string[];
  hasEarlier: boolean;
  hasLater: boolean;
}

export interface TurnUiState {
  open: boolean;
}

type TurnWorkRequestIdentity = {
  readonly sessionId: string;
  readonly visit: number;
  readonly authorityBefore: TranscriptWorkAuthority;
};

export type TurnWorkRequestState = TurnWorkRequestIdentity &
  ({ readonly phase: "loading" } | { readonly phase: "failed"; readonly error: string });

export type TurnMeta = TranscriptTurnMeta;
export type UiMessageImage = TranscriptUiImage;

export const UI_ROLE = TRANSCRIPT_ROLE;

export type UserMessage = TranscriptUserRow;
export type AutomationMessage = TranscriptAutomationRow;
export type AssistantMessage = TranscriptAssistantRow;
export type ReasoningMessage = TranscriptReasoningRow;
export type ActivityMessage = TranscriptActivityRow;
export type TodoMessage = TranscriptTodoRow;
export type StatusMessage = TranscriptStatusRow;
export type ErrorMessage = TranscriptErrorRow;

export type UiMessage = TranscriptRow;
export type Role = UiMessage["role"];
export type UiMessageOf<R extends Role> = Extract<UiMessage, { role: R }>;

export function hasRole<R extends Role>(message: UiMessage, role: R): message is UiMessageOf<R> {
  return message.role === role;
}
