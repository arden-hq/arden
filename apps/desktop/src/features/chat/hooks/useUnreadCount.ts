import { useMemo, useState } from "react";
import { drawnRowOrder, type SenderRun } from "@/domain/chat/senderRuns";
import type { MessageSegment } from "@/domain/chat/messageSegments";

export function useUnreadCount({
  runs,
  displaySegments,
  visibleOrder,
  following
}: {
  runs: readonly SenderRun[];
  displaySegments: readonly MessageSegment[];
  visibleOrder: readonly string[];
  following: boolean;
}): number {
  const [seenLastId, setSeenLastId] = useState<string | null>(null);
  const unreadOrder = useMemo(
    () => drawnRowOrder(runs, displaySegments, visibleOrder),
    [runs, displaySegments, visibleOrder]
  );
  const lastUnreadId = unreadOrder.at(-1) ?? null;
  const seenIndex = seenLastId === null ? -1 : unreadOrder.indexOf(seenLastId);
  const seenNow = following || seenIndex === -1 ? lastUnreadId : seenLastId;
  if (seenNow !== seenLastId) setSeenLastId(seenNow);
  return following || seenIndex === -1 ? 0 : unreadOrder.length - 1 - seenIndex;
}
