import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { formatClock } from "@arden-hq/std/time";
import { sessionById } from "@/stores/session-sets";
import type { SessionListItem } from "@/api/types";

const trimmedNameOf = (session: { readonly name: SessionName } | undefined): string | undefined =>
  session === undefined ? undefined : nameText(session.name)?.trim();

export function forkClockTime(at: string): string {
  return formatClock(new Date(at));
}

export function forkedParentName(
  sessions: ReadonlyArray<SessionListItem>,
  parentId: string
): string {
  return trimmedNameOf(sessionById(sessions, parentId)) || "parent Chat";
}
