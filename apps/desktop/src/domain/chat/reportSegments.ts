import { UI_ROLE } from "@/stores/message-types";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

type ReportOwner = Pick<TranscriptDisplayMeta, "role" | "hasSenderRow">;

export function reportSegmentStarts(
  segment: MessageSegment | undefined,
  owner: ReportOwner | undefined
): boolean {
  if (segment === undefined) return false;
  if (segment.userId === null && segment.childIds.length > 0 && owner?.role !== UI_ROLE.automation)
    return false;
  return owner?.hasSenderRow ?? false;
}

export function reportSegmentOnly({
  segment,
  owner,
  hostingTurns,
  liveTurnId
}: {
  segment: MessageSegment | null;
  owner: ReportOwner | null;
  hostingTurns: ReadonlySet<string>;
  liveTurnId: string | null;
}): boolean {
  if (segment === null) return false;
  if ([segment.userId, segment.turnId].some((id) => id !== null && hostingTurns.has(id)))
    return false;
  if (liveTurnId !== null && segment.turnId === liveTurnId) return false;
  return segment.childIds.length === 0 && reportSegmentStarts(segment, owner ?? undefined);
}
