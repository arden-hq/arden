import { turnAnswerId } from "@/domain/chat/turnAnswer";
import { buildTurnPhases, TURN_PHASE_ENTRY_KIND } from "@/features/chat/lib/turnPhases";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

export function liveTurnPhase({
  running,
  currentTurnId,
  segments,
  transcriptDisplay
}: {
  readonly running: boolean;
  readonly currentTurnId: string | null;
  readonly segments: readonly MessageSegment[];
  readonly transcriptDisplay: ReadonlyMap<string, TranscriptDisplayMeta>;
}): { readonly itemIds: readonly string[]; readonly answering: boolean } | null {
  if (!running || currentTurnId === null) return null;
  const segment = segments.find((item) => item.turnId === currentTurnId);
  if (segment === undefined) return null;
  const rowOf = (id: string) => transcriptDisplay.get(id);
  const answerId = turnAnswerId(segment.childIds, rowOf);
  const phase = buildTurnPhases(currentTurnId, segment.userId, segment.childIds, rowOf, {
    ended: false,
    answered: answerId !== null
  }).at(-1);
  return phase === undefined
    ? null
    : {
        itemIds: phase.itemIds,
        answering: phase.entries.some(
          (entry) => entry.kind === TURN_PHASE_ENTRY_KIND.message && entry.id === answerId
        )
      };
}
