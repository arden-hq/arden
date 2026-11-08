import { useMemo } from "react";
import { messageSegmentRelation, type MessageSegment } from "@/domain/chat/messageSegments";
import { reportSegmentOnly, reportSegmentStarts } from "@/domain/chat/reportSegments";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { UiMessage } from "@/stores/types";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import type { ChatGapKind } from "@/features/chat/lib/chatVirtualizer";

export function useSegmentRhythm({
  runs,
  displaySegments,
  reportOwners,
  hostingTurns,
  running,
  currentTurnId,
  transcriptDisplay
}: {
  runs: readonly { readonly indexes: readonly number[] }[];
  displaySegments: readonly MessageSegment[];
  reportOwners: readonly (UiMessage | undefined)[];
  hostingTurns: ReadonlySet<string>;
  running: boolean;
  currentTurnId: string | null;
  transcriptDisplay: ReadonlyMap<string, TranscriptDisplayMeta>;
}) {
  const openingTurnRoles = useStore(
    useShallow((state) =>
      runs.map((run) => {
        const turnId = displaySegments[run.indexes[0] ?? -1]?.turnId;
        return turnId == null ? undefined : state.messages.get(turnId)?.role;
      })
    )
  );
  return useMemo(() => {
    const lineAt = (at: number | undefined) => {
      if (at === undefined) return false;
      const owner = reportOwners[at];
      return reportSegmentOnly({
        segment: displaySegments[at],
        owner,
        hostingTurns,
        liveTurnId: running ? currentTurnId : null
      });
    };
    const continuesListAt = (at: number) =>
      at > 0 && lineAt(runs[at]?.indexes[0]) && lineAt(runs[at - 1]?.indexes.at(-1));
    const openingAt = (at: number): "prompt" | "hidden" | "continuation" | undefined => {
      const first = displaySegments[runs[at]?.indexes[0] ?? -1];
      if (at === 0 || continuesListAt(at) || first === undefined) return undefined;
      const previous = runs[at - 1]?.indexes.flatMap((index) => displaySegments[index] ?? []) ?? [];
      const relation = messageSegmentRelation({
        previous,
        current: first,
        displayOf: (id) => transcriptDisplay.get(id)
      });
      if (relation === "same-turn") return "continuation";
      if (first.turnId === null) return undefined;
      const promptShown = first.userId != null || openingTurnRoles[at] === "automation";
      return promptShown ? "prompt" : "hidden";
    };
    const startsReportAt = (at: number) => {
      const first = runs[at]?.indexes[0];
      return (
        first !== undefined && reportSegmentStarts(displaySegments[first], reportOwners[first])
      );
    };
    const gapBeforeAt = (at: number): ChatGapKind => {
      if (at === 0) return "none";
      if (continuesListAt(at)) return "group";
      if (startsReportAt(at)) return "block";
      const opening = openingAt(at);
      if (opening === "continuation" || opening === "hidden") return "block";
      return opening === undefined ? "seam" : "turn";
    };
    return { continuesListAt, startsReportAt, gapBeforeAt };
  }, [
    runs,
    displaySegments,
    reportOwners,
    hostingTurns,
    running,
    currentTurnId,
    transcriptDisplay,
    openingTurnRoles
  ]);
}
