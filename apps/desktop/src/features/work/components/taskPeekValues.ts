import { sessionById } from "@/stores/session-sets";
import type { SessionListItem } from "@/api/types";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";

export const TICKET_REST = 416;

export const TICKET_MAX = 640;

export type TaskPeekTab = "updates" | "note";

export type TaskPeekContentTo = "steps" | "criteria";

export function isSpaceChat(sessions: readonly SessionListItem[], sessionId: string): boolean {
  const chat = sessionById(sessions, sessionId);
  return chat !== undefined && isSpaceConversation(chat);
}
