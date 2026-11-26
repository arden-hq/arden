import { UI_ROLE } from "@/stores/message-types";
import { useMemo } from "react";
import {
  messageSegmentRelation,
  type MessageSegment,
  MESSAGE_SEGMENT_RELATION
} from "@/domain/chat/messageSegments";
import { reportSegmentOnly, reportSegmentStarts } from "@/domain/chat/reportSegments";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { ChatGapKind } from "@/features/chat/lib/chatVirtualizer";

const SEGMENT_OPENING = {
  prompt: "prompt",
  continuation: "continuation",
  hidden: "hidden"
} as const;
type SegmentOpening = (typeof SEGMENT_OPENING)[keyof typeof SEGMENT_OPENING];

export type UseSegmentRhythmResult = {
  continuesListAt: (at: number) => boolean;
  startsReportAt: (at: number) => boolean;
  gapBeforeAt: (at: number) => ChatGapKind;
};

export function useSegmentRhythm({
  runs,
  displaySegments,
  hostingTurns,
  running,
  currentTurnId,
  transcriptDisplay
}: {
  runs: readonly { readonly indexes: readonly number[] }[];
  displaySegments: readonly MessageSegment[];
  hostingTurns: ReadonlySet<string>;
  running: boolean;
  currentTurnId: string | null;
  transcriptDisplay: ReadonlyMap<string, TranscriptDisplayMeta>;
}): UseSegmentRhythmResult {
  return useMemo(() => {
    const ownerOf = (segment: MessageSegment | undefined) =>
      transcriptDisplay.get(segment?.userId ?? segment?.turnId ?? "");
    const lineAt = (at: number | undefined) => {
      if (at === undefined) return false;
      const segment = displaySegments[at];
      return reportSegmentOnly({
        segment: segment ?? null,
        owner: ownerOf(segment) ?? null,
        hostingTurns,
        liveTurnId: running ? currentTurnId : null
      });
    };
    const continuesListAt = (at: number) =>
      at > 0 && lineAt(runs[at]?.indexes[0]) && lineAt(runs[at - 1]?.indexes.at(-1));
    const openingAt = (at: number): SegmentOpening | undefined => {
      const first = displaySegments[runs[at]?.indexes[0] ?? -1];
      if (at === 0 || continuesListAt(at) || first === undefined) return undefined;
      const previous = runs[at - 1]?.indexes.flatMap((index) => displaySegments[index] ?? []) ?? [];
      const relation = messageSegmentRelation({
        previous,
        current: first,
        displayOf: (id) => transcriptDisplay.get(id)
      });
      if (relation === MESSAGE_SEGMENT_RELATION.sameTurn) return SEGMENT_OPENING.continuation;
      if (first.turnId === null) return undefined;
      const promptShown =
        first.userId != null || transcriptDisplay.get(first.turnId)?.role === UI_ROLE.automation;
      return promptShown ? SEGMENT_OPENING.prompt : SEGMENT_OPENING.hidden;
    };
    const startsReportAt = (at: number) => {
      const first = runs[at]?.indexes[0];
      const segment = first === undefined ? undefined : displaySegments[first];
      return reportSegmentStarts(segment, ownerOf(segment));
    };
    const gapBeforeAt = (at: number): ChatGapKind => {
      if (at === 0) return "none";
      if (continuesListAt(at)) return "group";
      if (startsReportAt(at)) return "block";
      const opening = openingAt(at);
      if (opening === SEGMENT_OPENING.continuation || opening === SEGMENT_OPENING.hidden)
        return "block";
      return opening === undefined ? "seam" : "turn";
    };
    return { continuesListAt, startsReportAt, gapBeforeAt };
  }, [runs, displaySegments, hostingTurns, running, currentTurnId, transcriptDisplay]);
}
