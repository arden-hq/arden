import type {
  ChatReplyContext,
  AgentResult,
  ChatUpdate,
  CommunicationEnvelope
} from "@arden-hq/protocol/chat";
import type {
  ChatSentFrom,
  ConnectionArrival,
  InteractionSender,
  TurnToolCallCount
} from "@arden-hq/protocol/chat";
import type { TodoStatus } from "@arden-hq/protocol/sessions/todos";
import type { WorkAuthority } from "@/stores/work-authority";
import { type ActivityState } from "@/stores/activity-types";

export interface TodoListState {
  items: Array<{ content: string; status: TodoStatus }>;
  explanation: string | null;
}

export interface SessionTodo extends TodoListState {
  edited: boolean;
}

export interface TurnWorkState {
  authorityBefore: WorkAuthority;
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
  readonly authorityBefore: WorkAuthority;
};

export type TurnWorkRequestState = TurnWorkRequestIdentity &
  ({ readonly phase: "loading" } | { readonly phase: "failed"; readonly error: string });

export interface TurnMeta {
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  hasWork: boolean;
  hasToolWork: boolean;
  toolCalls: readonly TurnToolCallCount[];
  workBefore: WorkAuthority;
}

export interface UiMessageImage {
  mediaType: "image/png" | "image/jpeg";
  data: string;
}

export interface UiMessageSource {
  turnId: string | null;
  sourceIndex: number | null;
  sourcePartIndex: number | null;
  sourceMessageId: string | null;
  suppressEntryMotion: boolean;
}

interface UiMessageBase extends UiMessageSource {
  id: string;
  content: string;
  turn: TurnMeta | null;
}

interface ReplyFields {
  replyTo: ReadonlyArray<ChatReplyContext> | null;
}

export type UiMessagePatch = Partial<
  Pick<UiMessageBase, "content" | "turn" | "turnId" | "sourceMessageId"> &
    Pick<AssistantMessage, "replacesAnswer" | "beingFixed" | "replyTo"> &
    Pick<UserMessage, "continuesWork">
>;

interface PromptRowFields extends ReplyFields {
  sentFrom: ChatSentFrom | null;
  images: UiMessageImage[];
  sender: InteractionSender | null;
  startsTurn: boolean;
}

export const UI_ROLE = {
  user: "user",
  automation: "automation",
  assistant: "assistant",
  reasoning: "reasoning",
  activity: "activity",
  todo: "todo",
  status: "status",
  error: "error"
} as const;

export interface UserMessage extends UiMessageBase, PromptRowFields {
  role: typeof UI_ROLE.user;
  agentResult: AgentResult | null;
  communication: CommunicationEnvelope | null;
  update: ChatUpdate | null;
  questionAnswerId: string | null;
  continuesWork: boolean;
  connection: ConnectionArrival | null;
  fromChat: { sessionId: string; sessionRef: string } | null;
  forwardedFrom: { sessionId: string; sessionRef: string; messageId: string } | null;
  turnShell: boolean;
}

export interface AutomationMessage extends UiMessageBase, PromptRowFields {
  role: typeof UI_ROLE.automation;
  automation: {
    taskId: string;
    name: string;
    prompt: string;
    contextMode: "fresh" | "continue" | "fork";
  };
}

export interface AssistantMessage extends UiMessageBase, ReplyFields {
  role: typeof UI_ROLE.assistant;
  assistantPhase: "commentary" | "final_answer" | null;
  replacesAnswer: boolean;
  beingFixed: boolean;
}

export interface ReasoningMessage extends UiMessageBase {
  role: typeof UI_ROLE.reasoning;
}

export interface ActivityMessage extends UiMessageBase {
  role: typeof UI_ROLE.activity;
  activity: ActivityState;
}

export interface TodoMessage extends UiMessageBase {
  role: typeof UI_ROLE.todo;
  todo: TodoListState;
}

export interface StatusMessage extends UiMessageBase {
  role: typeof UI_ROLE.status;
}

export interface ErrorMessage extends UiMessageBase {
  role: typeof UI_ROLE.error;
  detail: string | null;
}

export type UiMessage =
  | UserMessage
  | AutomationMessage
  | AssistantMessage
  | ReasoningMessage
  | ActivityMessage
  | TodoMessage
  | StatusMessage
  | ErrorMessage;

export type Role = UiMessage["role"];

export type UiMessageOf<R extends Role> = Extract<UiMessage, { role: R }>;

export function hasRole<R extends Role>(message: UiMessage, role: R): message is UiMessageOf<R> {
  return message.role === role;
}
