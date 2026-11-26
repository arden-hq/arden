import { sessionById } from "@/stores/session-sets";
import type { SessionListItem } from "@/api/types";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";

export const TICKET_REST = 416;

export const TICKET_MAX = 640;

export const TASK_PEEK_TAB = { updates: "updates", note: "note" } as const;

export type TaskPeekTab = (typeof TASK_PEEK_TAB)[keyof typeof TASK_PEEK_TAB];

export const TASK_PEEK_CONTENT_TO = { steps: "steps", criteria: "criteria" } as const;

export type TaskPeekContentTo = (typeof TASK_PEEK_CONTENT_TO)[keyof typeof TASK_PEEK_CONTENT_TO];

export function isSpaceChat(sessions: readonly SessionListItem[], sessionId: string): boolean {
  const chat = sessionById(sessions, sessionId);
  return chat !== undefined && isSpaceConversation(chat);
}
