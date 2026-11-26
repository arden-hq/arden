import { UI_ROLE } from "@/stores/message-types";
import type {
  ActivityMessage,
  AssistantMessage,
  AutomationMessage,
  ErrorMessage,
  ReasoningMessage,
  StatusMessage,
  TodoMessage,
  UiMessageSource,
  UserMessage
} from "@/stores/message-types";

type Fields<M extends { id: string; content: string; role: string }> = Pick<M, "id" | "content"> &
  Partial<Omit<M, "id" | "content" | "role">>;

const UNSOURCED: UiMessageSource = {
  turnId: null,
  sourceIndex: null,
  sourcePartIndex: null,
  sourceMessageId: null,
  suppressEntryMotion: false
};

export function userRow(fields: Fields<UserMessage>): UserMessage {
  return {
    ...UNSOURCED,
    turn: null,
    replyTo: null,
    sentFrom: null,
    images: [],
    sender: null,
    startsTurn: true,
    agentResult: null,
    communication: null,
    update: null,
    questionAnswerId: null,
    continuesWork: false,
    connection: null,
    fromChat: null,
    forwardedFrom: null,
    turnShell: false,
    ...fields,
    role: UI_ROLE.user
  };
}

export function automationRow(
  fields: Fields<AutomationMessage> & Pick<AutomationMessage, "automation">
): AutomationMessage {
  return {
    ...UNSOURCED,
    turn: null,
    replyTo: null,
    sentFrom: null,
    images: [],
    sender: null,
    startsTurn: true,
    ...fields,
    role: UI_ROLE.automation
  };
}

export function assistantRow(fields: Fields<AssistantMessage>): AssistantMessage {
  return {
    ...UNSOURCED,
    turn: null,
    replyTo: null,
    assistantPhase: null,
    replacesAnswer: false,
    beingFixed: false,
    ...fields,
    role: UI_ROLE.assistant
  };
}

export function reasoningRow(fields: Fields<ReasoningMessage>): ReasoningMessage {
  return { ...UNSOURCED, turn: null, ...fields, role: UI_ROLE.reasoning };
}

export function activityRow(
  fields: Fields<ActivityMessage> & Pick<ActivityMessage, "activity">
): ActivityMessage {
  return { ...UNSOURCED, turn: null, ...fields, role: UI_ROLE.activity };
}

export function todoRow(fields: Fields<TodoMessage> & Pick<TodoMessage, "todo">): TodoMessage {
  return { ...UNSOURCED, turn: null, ...fields, role: UI_ROLE.todo };
}

export function statusRow(fields: Fields<StatusMessage>): StatusMessage {
  return { ...UNSOURCED, turn: null, ...fields, role: UI_ROLE.status };
}

export function errorRow(
  fields: Fields<ErrorMessage> & Pick<ErrorMessage, "detail">
): ErrorMessage {
  return { ...UNSOURCED, turn: null, ...fields, role: UI_ROLE.error };
}
