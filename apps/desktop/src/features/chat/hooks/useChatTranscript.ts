import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { abandonMessageJump, completeMessageJump } from "@/actions/messageJump";
import { markConversationRead } from "@/actions/read-state";
import type { Landing } from "@/domain/chat/continuity";
import {
  createMessageSegmentsSelector,
  messageSegmentHasContent,
  messageSegmentRelation,
  type MessageSegment
} from "@/domain/chat/messageSegments";
import type { MessageSourceFocus } from "@/domain/chat/messageSourceFocus";
import { visibleMessageIds } from "@/domain/chat/messageVisibility";
import { reportSegmentOnly, reportSegmentStarts } from "@/domain/chat/reportSegments";
import { drawnRowOrder, type SenderRun } from "@/domain/chat/senderRuns";
import { useTurnsHostingBlocks } from "@/features/chat/components/chatQuestionHooks";
import type { ChatGapKind } from "@/features/chat/lib/chatVirtualizer";
import {
  chatOpenRecordingEpoch,
  currentChatOpenNavigationId,
  markChatOpen,
  traceChatScrollFrame
} from "@/lib/dom/chatOpenPerformance";
import { retryEachFrame } from "@/lib/dom/schedule";
import type { LandCommand } from "@/lib/dom/scrollEngineTypes";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useEventListener } from "@/lib/react/useEventListener";
import { useMirror } from "@/lib/react/useMirror";
import { useSubscription } from "@/lib/react/useSubscription";
import { useTimeout } from "@/lib/react/useTimeout";
import { useStore, type Role } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { sessionById } from "@/stores/session-sets";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { State } from "@/stores/types";

export function shouldLoadOlderPage(opts: {
  readonly hasMoreBefore: boolean;
  readonly loadingBefore: boolean;
  readonly firstDrawnIndex: number | undefined;
  readonly scrollTopPx: number;
  readonly nearTail: boolean;
}): boolean {
  if (!opts.hasMoreBefore || opts.loadingBefore) return false;
  return opts.scrollTopPx < 120 || (opts.firstDrawnIndex === 0 && !opts.nearTail);
}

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

export function useChatOpenPaint({
  sessionId,
  sessionReady,
  positioned,
  placed,
  following,
  scrollRef
}: {
  readonly sessionId: string | null;
  readonly sessionReady: boolean;
  readonly positioned: boolean;
  readonly placed: boolean;
  readonly following: boolean;
  readonly scrollRef: { readonly current: HTMLElement | null };
}): void {
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const [navigationId] = useState(() =>
    sessionId === null ? undefined : currentChatOpenNavigationId(sessionId)
  );
  useSubscription(() => {
    const epoch = chatOpenRecordingEpoch();
    if (epoch === undefined) return;
    return retryEachFrame(() => {
      if (chatOpenRecordingEpoch() !== epoch) return true;
      const element = scrollRef.current;
      if (element) traceChatScrollFrame({ element, positioned, placed, following });
      return false;
    }, 480);
  }, [following, placed, positioned, scrollRef, sessionId]);
  useMirror(
    sessionReady && positioned,
    (ready) => {
      if (navigationId !== undefined && sessionId !== null && ready)
        markChatOpen({ sessionId, phase: "positioned", navigationId });
    },
    { restartOn: [navigationId, sessionId] }
  );
  useAfterFrames(
    () => {
      if (navigationId !== undefined && sessionId !== null && isWindowPresented())
        markChatOpen({ sessionId, phase: "first_readable_frame", navigationId });
    },
    navigationId !== undefined && presented && placed && sessionId !== null ? 2 : null,
    { restartOn: [navigationId, sessionId] }
  );
}

export function useChatSegments({
  order,
  transcriptDisplay,
  running,
  currentTurnId
}: {
  order: string[];
  transcriptDisplay: State["transcriptDisplay"];
  running: boolean;
  currentTurnId: string | null;
}): {
  visibleOrder: string[];
  hostingTurns: ReadonlySet<string>;
  segments: MessageSegment[];
  displaySegments: MessageSegment[];
} {
  const flags = useMemo(() => {
    const roles: Array<Role | null> = [];
    const turnIds: Array<string | null> = [];
    const hiddenPromptFlags: boolean[] = [];
    const startsTurnFlags: boolean[] = [];
    const automationPromptFlags: boolean[] = [];
    const arrivalFlags: boolean[] = [];
    const contents: string[] = [];
    const correspondenceFlags: boolean[] = [];
    for (const id of order) {
      const m = transcriptDisplay.get(id);
      roles.push(m?.role ?? null);
      turnIds.push(m?.turnId ?? null);
      hiddenPromptFlags.push(m?.hiddenPrompt ?? false);
      startsTurnFlags.push(m?.startsTurn ?? true);
      automationPromptFlags.push(m?.hasAutomationPrompt ?? false);
      arrivalFlags.push(m?.isArrival ?? false);
      contents.push(m?.hasAssistantText ? "x" : "");
      correspondenceFlags.push(m?.isCorrespondence ?? false);
    }
    return {
      roles,
      turnIds,
      hiddenPromptFlags,
      startsTurnFlags,
      automationPromptFlags,
      arrivalFlags,
      contents,
      correspondenceFlags
    };
  }, [order, transcriptDisplay]);
  const visibleOrder = useMemo(() => visibleMessageIds({ ids: order, ...flags }), [order, flags]);
  const hostingTurns = useTurnsHostingBlocks();
  const selectSegments = useMemo(() => createMessageSegmentsSelector(), []);
  const segments = useMemo(
    () =>
      selectSegments(
        { ids: order, ...flags, visibleIds: visibleOrder },
        {
          display: transcriptDisplay,
          activeTurnId: running ? currentTurnId : null,
          hosts: hostingTurns
        }
      ),
    [
      selectSegments,
      hostingTurns,
      transcriptDisplay,
      running,
      currentTurnId,
      order,
      flags,
      visibleOrder
    ]
  );
  const displaySegments = useMemo(
    () => segments.filter((s) => messageSegmentHasContent(s, transcriptDisplay, hostingTurns)),
    [segments, transcriptDisplay, hostingTurns]
  );
  return { visibleOrder, hostingTurns, segments, displaySegments };
}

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
}): {
  continuesListAt: (at: number) => boolean;
  startsReportAt: (at: number) => boolean;
  gapBeforeAt: (at: number) => ChatGapKind;
} {
  return useMemo(() => {
    const ownerOf = (s: MessageSegment | undefined) =>
      transcriptDisplay.get(s?.userId ?? s?.turnId ?? "");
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
    const startsReportAt = (at: number) => {
      const first = runs[at]?.indexes[0];
      const segment = first === undefined ? undefined : displaySegments[first];
      return reportSegmentStarts(segment, ownerOf(segment));
    };
    const gapBeforeAt = (at: number): ChatGapKind => {
      if (at === 0) return "none";
      if (continuesListAt(at)) return "group";
      if (startsReportAt(at)) return "block";
      const first = displaySegments[runs[at]?.indexes[0] ?? -1];
      if (first === undefined) return "seam";
      const previous = runs[at - 1]?.indexes.flatMap((index) => displaySegments[index] ?? []) ?? [];
      const relation = messageSegmentRelation({
        previous,
        current: first,
        displayOf: (id) => transcriptDisplay.get(id)
      });
      if (relation === "same-turn") return "block";
      if (first.turnId === null) return "seam";
      const promptShown =
        first.userId != null || transcriptDisplay.get(first.turnId)?.role === UI_ROLE.automation;
      return promptShown ? "turn" : "block";
    };
    return { continuesListAt, startsReportAt, gapBeforeAt };
  }, [runs, displaySegments, hostingTurns, running, currentTurnId, transcriptDisplay]);
}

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
}): {
  readonly entryDestination: ChatEntryDestination;
  readonly sourceDestination: ChatTarget | undefined;
  readonly indexForMessage: (messageId: string) => number | undefined;
} {
  const segmentIndexByMessage = useMemo(() => {
    const indexes = new Map<string, number>();
    runs.forEach((run, row) => {
      for (const index of run.indexes) {
        const segment = displaySegments[index];
        if (!segment) continue;
        for (const id of [segment.turnId, segment.userId, ...segment.childIds])
          if (id != null && !indexes.has(id)) indexes.set(id, row);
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
  useTimeout(() => setContinuityExpired(true), sessionReady && !continuityReady ? 1_200 : null);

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
  const newLineRowKey = newLineLanding.kind === "row" ? runs[newLineLanding.index]?.key : undefined;
  const entryDestination = useMemo<ChatEntryDestination>(() => {
    if (sourceFocus?.sessionId === currentSessionId && sourceFocus.phase !== "settled") {
      const key = `source:${sourceFocus.nonce}`;
      const onAbandon = () => abandonMessageJump(sourceFocus);
      if (sourceFocus.phase === "loading") return { kind: "navigation-loading", key, onAbandon };
      if (sourceDestination === undefined) return { kind: "navigation-pending", key, onAbandon };
      return { kind: "target", key, index: sourceFocusSegmentIndex, land: sourceDestination };
    }
    if (!continuityReady) return continuityExpired ? { kind: "tail" } : { kind: "pending" };
    if (newLineLanding.kind === "none") return { kind: "tail" };
    return {
      kind: "target",
      key: `unread:${newLineKey}`,
      index: newLineLanding.kind === "row" ? newLineLanding.index : undefined,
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

function markIfVisible(sessionId: string | null): void {
  if (!sessionId || document.visibilityState !== "visible" || !document.hasFocus()) return;
  void markConversationRead(sessionId).catch(() => undefined);
}

export function useConversationReadMarker(sessionId: string | null, completionKey?: string): void {
  const hasUnread = useStore(
    (state) => sessionById(state.sessions, sessionId)?.has_unread === true
  );
  const previousUnread = useRef({ sessionId, value: hasUnread });
  const previousCompletion = useRef({ sessionId, key: completionKey });

  useAsyncWork(() => markIfVisible(sessionId), [sessionId]);
  const mark = () => markIfVisible(sessionId);
  useEventListener(window, "focus", mark);
  useEventListener(document, "visibilitychange", mark);

  useAsyncWork(() => {
    const previous = previousUnread.current;
    previousUnread.current = { sessionId, value: hasUnread };
    if (previous.sessionId === sessionId && !previous.value && hasUnread) {
      markIfVisible(sessionId);
    }
  }, [hasUnread, sessionId]);

  useAsyncWork(() => {
    const previous = previousCompletion.current;
    previousCompletion.current = { sessionId, key: completionKey };
    if (
      previous.sessionId === sessionId &&
      completionKey !== undefined &&
      completionKey !== previous.key
    ) {
      markIfVisible(sessionId);
    }
  }, [completionKey, sessionId]);
}
