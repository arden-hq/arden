import type { SessionListItem } from "@/api/types";
import { spaceListedChats } from "@/domain/chat/sessionPresentation";

export function spaceChats(
  spaceKey: string,
  sessions: readonly SessionListItem[]
): Pick<SessionListItem, "session_id" | "name">[] {
  return spaceListedChats(sessions, spaceKey).map((row) => ({
    session_id: row.session_id,
    name: row.name
  }));
}
