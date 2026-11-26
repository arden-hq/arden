import { runIsActive, spaceIdOf } from "@arden-hq/protocol/sessions";
import { isSystemRun } from "@arden-hq/protocol/views";
import type { SessionListItem } from "@/api/types";
import { isConversationSession } from "@/domain/chat/sessionPresentation";

export interface SpaceSessions {
  readonly rows: SessionListItem[];
  working: boolean;
  workingChat?: SessionListItem;
  unread: boolean;
  lastActivity: string;
}

export function indexSpaceSessions(
  sessions: readonly SessionListItem[],
  workingIds: ReadonlySet<string>,
  unreadIds: ReadonlySet<string>
): ReadonlyMap<string, SpaceSessions> {
  const index = new Map<string, SpaceSessions>();
  for (const row of sessions) {
    const spaceId = spaceIdOf(row.space);
    if (spaceId === null) continue;
    let space = index.get(spaceId);
    if (!space) {
      space = { rows: [], working: false, unread: false, lastActivity: "" };
      index.set(spaceId, space);
    }
    if (workingIds.has(row.session_id) && !isSystemRun(row.presentation)) {
      space.working = true;
      if (preferWorkingChat(row, space.workingChat)) space.workingChat = row;
    }
    if (!isConversationSession(row)) continue;
    space.rows.push(row);
    space.unread ||= unreadIds.has(row.session_id);
    if (row.last_activity > space.lastActivity) space.lastActivity = row.last_activity;
  }
  return index;
}

function preferWorkingChat(row: SessionListItem, previous: SessionListItem | undefined): boolean {
  if (previous === undefined) return true;
  const hasRun = runIsActive(row.run);
  const previousHasRun = runIsActive(previous.run);
  if (hasRun !== previousHasRun) return hasRun;
  if (row.last_activity !== previous.last_activity)
    return row.last_activity > previous.last_activity;
  return row.session_id > previous.session_id;
}
