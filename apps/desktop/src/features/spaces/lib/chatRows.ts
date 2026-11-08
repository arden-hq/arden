import type { SpaceDetail, SpaceSession } from "@arden-hq/protocol/spaces";
import type { SessionListItem } from "@/api/types";
import { spaceListedChats } from "@/domain/chat/sessionPresentation";

export function spaceChats(
  detail: SpaceDetail,
  sessions: readonly SessionListItem[]
): SpaceSession[] {
  const summaries = new Map(detail.sessions.map((chat) => [chat.session_id, chat.summary]));
  return spaceListedChats(sessions, detail.key).map((row) => ({
    session_id: row.session_id,
    name: row.name,
    last_activity: row.last_activity,
    summary: summaries.get(row.session_id) ?? null
  }));
}
