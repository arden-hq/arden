import { formatClock } from "@arden-hq/std/time";
import { sessionById } from "@/stores/session-sets";
import type { SessionListItem } from "@/api/types";

export function forkClockTime(at: string): string {
  return formatClock(new Date(at));
}

export function forkedParentName(
  sessions: ReadonlyArray<SessionListItem>,
  parentId: string
): string {
  return sessionById(sessions, parentId)?.name?.trim() || "parent Chat";
}
