import type { ValueTable } from "@/lib/valueTable";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import type { SenderRun } from "@/domain/chat/senderRuns";
import { useCallback, useMemo, useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { abandonMessageJump, completeMessageJump } from "@/actions/messageJump";
import {
  type MessageSourceFocus,
  MESSAGE_SOURCE_FOCUS_PHASE
} from "@/domain/chat/messageSourceFocus";
import { type Landing, LANDING_KIND } from "@/domain/chat/continuity";
import type { LandCommand } from "@/lib/dom/scrollEngineTypes";

const CONTINUITY_WAIT_MS = 1_200;

type ChatTarget = Omit<LandCommand, "motion">;

type ChatEntryDestination =
  | { readonly kind: "pending" }
  | { readonly kind: "navigation-loading"; readonly key: string; readonly onAbandon: () => void }
  | { readonly kind: "navigation-pending"; readonly key: string; readonly onAbandon: () => void }
  | { readonly kind: "tail" }
  | {
      readonly kind: "target";
      readonly key: string;
      readonly index: number | undefined;
      readonly land: ChatTarget;
    };

export const CHAT_ENTRY_DESTINATION_KIND: ValueTable<ChatEntryDestination["kind"]> = {
  pending: "pending",
  target: "target",
  tail: "tail",
  navigationLoading: "navigation-loading",
  navigationPending: "navigation-pending"
};

export type UseChatEntryDestinationResult = {
  entryDestination: ChatEntryDestination;
  sourceDestination: ChatTarget | undefined;
  indexForMessage: (messageId: string) => number | undefined;
};

export function useChatEntryDestination({
  currentSessionId,
  sessionReady,
  sourceFocus,
  firstSourceFocusId,
  runs,
  displaySegments,
  continuityReady,
  newLineLanding,
  newLineKey
}: {
  readonly currentSessionId: string | null;
  readonly sessionReady: boolean;
  readonly sourceFocus: MessageSourceFocus | null;
  readonly firstSourceFocusId: string | null;
  readonly runs: readonly SenderRun[];
  readonly displaySegments: readonly MessageSegment[];
  readonly continuityReady: boolean;
  readonly newLineLanding: Landing;
  readonly newLineKey: string | null;
}): UseChatEntryDestinationResult {
  const segmentIndexByMessage = useMemo(() => {
    const indexes = new Map<string, number>();
    runs.forEach((run, row) => {
      for (const index of run.indexes) {
        const segment = displaySegments[index];
        if (!segment) continue;
        for (const id of [segment.turnId, segment.userId, ...segment.childIds]) {
          if (id != null && !indexes.has(id)) indexes.set(id, row);
        }
      }
    });
    return indexes;
  }, [runs, displaySegments]);
  const indexForMessage = useCallback(
    (messageId: string) => segmentIndexByMessage.get(messageId),
    [segmentIndexByMessage]
  );
  const sourceFocusSegmentIndex = firstSourceFocusId
    ? (indexForMessage(firstSourceFocusId) ?? -1)
    : -1;
  const sourceFocusKey = runs[sourceFocusSegmentIndex]?.key;

  const [continuityExpired, setContinuityExpired] = useState(false);
  useTimeout(
    () => setContinuityExpired(true),
    sessionReady && !continuityReady ? CONTINUITY_WAIT_MS : null
  );

  const sourceDestination = useMemo((): ChatTarget | undefined => {
    if (!sourceFocus || sourceFocus.sessionId !== currentSessionId || sourceFocusKey === undefined)
      return undefined;
    return {
      key: sourceFocusKey,
      find: (content) => content.querySelector('[data-source-focus="true"]') ?? undefined,
      align: "center",
      onSettled: () => completeMessageJump(sourceFocus),
      onInterrupted: () => abandonMessageJump(sourceFocus)
    };
  }, [currentSessionId, sourceFocus, sourceFocusKey]);
  const newLineRowKey =
    newLineLanding.kind === LANDING_KIND.row ? runs[newLineLanding.index]?.key : undefined;
  const entryDestination = useMemo<ChatEntryDestination>(() => {
    if (
      sourceFocus?.sessionId === currentSessionId &&
      sourceFocus.phase !== MESSAGE_SOURCE_FOCUS_PHASE.settled
    ) {
      if (sourceFocus.phase === MESSAGE_SOURCE_FOCUS_PHASE.loading)
        return {
          kind: "navigation-loading",
          key: `source:${sourceFocus.nonce}`,
          onAbandon: () => abandonMessageJump(sourceFocus)
        };
      if (sourceDestination === undefined)
        return {
          kind: "navigation-pending",
          key: `source:${sourceFocus.nonce}`,
          onAbandon: () => abandonMessageJump(sourceFocus)
        };
      return {
        kind: "target",
        key: `source:${sourceFocus.nonce}`,
        index: sourceFocusSegmentIndex,
        land: sourceDestination
      };
    }
    if (!continuityReady) return continuityExpired ? { kind: "tail" } : { kind: "pending" };
    if (newLineLanding.kind === LANDING_KIND.none) return { kind: "tail" };
    return {
      kind: "target",
      key: `unread:${newLineKey}`,
      index: newLineLanding.kind === LANDING_KIND.row ? newLineLanding.index : undefined,
      land: {
        key: newLineRowKey,
        find: (content) => content.querySelector("[data-new-line]") ?? undefined,
        align: "start"
      }
    };
  }, [
    continuityExpired,
    continuityReady,
    currentSessionId,
    newLineKey,
    newLineLanding,
    newLineRowKey,
    sourceDestination,
    sourceFocus,
    sourceFocusSegmentIndex
  ]);
  return { entryDestination, sourceDestination, indexForMessage };
}
