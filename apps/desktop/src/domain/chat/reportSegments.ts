import type { MessageSegment } from "@/domain/chat/messageSegments";
import { hasSenderRow } from "@/domain/chat/senders";
import type { UiMessage } from "@/stores/types";

function isReportMessage(message: UiMessage | undefined): boolean {
  return hasSenderRow(message);
}

export function reportSegmentStarts(
  segment: MessageSegment | undefined,
  owner: UiMessage | undefined
): boolean {
  if (segment === undefined) return false;
  if (segment.userId === null && segment.childIds.length > 0 && owner?.role !== "automation")
    return false;
  return isReportMessage(owner);
}

export function reportSegmentOnly({
  segment,
  owner,
  hostingTurns,
  liveTurnId
}: {
  segment: MessageSegment | undefined;
  owner: UiMessage | undefined;
  hostingTurns: ReadonlySet<string>;
  liveTurnId: string | null;
}): boolean {
  if (segment === undefined) return false;
  if ([segment.userId, segment.turnId].some((id) => id !== null && hostingTurns.has(id)))
    return false;
  if (liveTurnId !== null && segment.turnId === liveTurnId) return false;
  return segment.childIds.length === 0 && reportSegmentStarts(segment, owner);
}
