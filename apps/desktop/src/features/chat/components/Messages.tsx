import { buildTurnPhases } from "@/features/chat/lib/turnPhases";
import { turnAnswerId } from "@/features/chat/lib/phaseEntryOrder";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { chatTurnRows } from "@/features/chat/lib/chatVirtualizer";
import { useChatEntryDestination } from "@/features/chat/hooks/useChatEntryDestination";
import { abandonMessageJump, jumpToLatest } from "@/actions/messageJump";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { recordRender } from "@/lib/dom/devRenderCounts";
import { AnimatePresence, motion } from "motion/react";
import { SelectionReplyPill } from "@/features/chat/components/SelectionReplyPill";
import clsx from "clsx";
import { ChevronDown } from "@/components/icons";
import { useShallow } from "zustand/react/shallow";
import { useStore, type Role } from "@/stores";
import { visibleMessageIds } from "@/domain/chat/messageVisibility";
import {
  createMessageSegmentsSelector,
  messageSegmentKey,
  messageSegmentHasContent
} from "@/domain/chat/messageSegments";
import { createSenderRunsSelector, drawnRowOrder } from "@/domain/chat/senderRuns";
import { firstMessageIdInSourceFocus } from "@/domain/chat/messageSourceFocus";
import { loadNewerHistory, loadOlderHistory } from "@/actions/history";
import { ForkedFromRow } from "@/features/chat/components/ForkedFromRow";
import { ThreadFromRow } from "@/features/chat/components/ThreadFromRow";
import {
  EXIT_FAST,
  POPOVER_ENTER_TRANSITION,
  POSE_PORTALED_POPOVER_IN,
  POSE_PORTALED_POPOVER_OUT,
  POSE_PORTALED_POPOVER_VISIBLE
} from "@/lib/motion/tokens";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/Marker";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { LoadingOrb } from "@/components/domain/space-mark/LoadingOrb";
import { MessageActionsHost } from "@/features/chat/components/MessageActions";
import { TranscriptRun } from "@/features/chat/components/TranscriptRun";
import { LiveTraceRow } from "@/features/chat/components/LiveTraceRow";
import { DelegatedWorkRow } from "@/features/chat/components/DelegatedWorkRow";
import { TurnBoundary } from "@/features/chat/components/TurnBoundary";
import { ChatRow } from "@/features/chat/components/ChatRow";
import { ICON } from "@/lib/theme/icons";
import { useChatWindow } from "@/features/chat/hooks/useChatWindow";
import { transcriptDisplayMeta } from "@/stores/transcript-display";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { shouldLoadOlderPage } from "@/features/chat/lib/chatPaging";

import { selectChatEmpty } from "@/features/chat/lib/emptyChat";
import { ChatHeadAsks, ChatLanding, ChatProposals } from "./ChatQuestions";
import { useChatWork, useTurnsHostingBlocks } from "@/features/chat/components/chatQuestionHooks";
import { ContinuityMark } from "@/features/chat/lib/continuityMark";
import { landingSegment, type Landing } from "@/domain/chat/continuity";
import {
  isHost,
  useAcknowledgeContinuity,
  useContinuityLane,
  type MarkerHost
} from "@/features/chat/hooks/useContinuityLane";
import { NewLine } from "@/features/chat/components/CommunicationRow";
import { useLatest } from "@/lib/react/useLatest";
import { useSegmentRhythm } from "@/features/chat/hooks/useSegmentRhythm";
import { useChatOpenPaint } from "@/features/chat/hooks/useChatOpenPaint";
import { useSessionSyncFailed } from "@/session-sync/useSessionSync";
import { countOf } from "@arden-hq/std/count";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { CHAT_BOTTOM_READER, readChatBottom } from "@/features/chat/lib/chatBottom";

const NO_LANDING: Landing = { kind: "none" };
const NO_IDS: readonly string[] = [];
const TAIL_OPENING = { kind: "tail" } as const;
const PROPOSALS_HEAD = { kind: "head" } as const;

export function Messages() {
  recordRender("Messages");
  const order = useStore((s) => s.order);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const spaceKey = useStore((s) => selectSessionSpaceKey(s, s.currentSessionId));
  const historyLoadedFor = useStore((s) => s.sessionView.historyLoadedFor);
  const canonicalHistoryRequired = useStore((s) => s.sessionView.canonicalHistoryRequired);
  const syncFailed = useSessionSyncFailed({ sessionId: currentSessionId });
  const sourceFocus = useStore((s) => s.sourceFocus);
  const running = useStore((s) => s.running);
  const currentTurnId = useStore((s) => s.currentTurnId);
  const compacting = useStore((s) => s.compacting);
  const historyPaging = useStore(
    useShallow((s) => ({
      hasMoreBefore: s.sessionView.historyHasMoreBefore,
      hasMoreAfter: s.sessionView.historyHasMoreAfter,
      loadingBefore: s.sessionView.historyLoadingBefore,
      loadingAfter: s.sessionView.historyLoadingAfter
    }))
  );
  const sessionReady =
    currentSessionId === null ||
    (historyLoadedFor === currentSessionId && (!canonicalHistoryRequired || syncFailed));
  const empty = useStore(selectChatEmpty);
  const { engine, view, scrollRef, attachScroller } = useScrollEngine();
  const { attachContent } = engine;
  const { following, nearTail: isNearBottom } = view;
  const isNearBottomRef = useLatest(isNearBottom);

  const firstDrawnRef = useRef(-1);
  const olderPageFailedRef = useRef(false);
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (
      shouldLoadOlderPage({
        hasMoreBefore: historyPaging.hasMoreBefore,
        loadingBefore: historyPaging.loadingBefore,
        firstDrawnIndex: firstDrawnRef.current,
        scrollTopPx: el.scrollTop,
        nearTail: isNearBottomRef.current
      })
    ) {
      olderPageFailedRef.current = false;
      void loadOlderHistory();
    }

    const bottomGap = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (bottomGap < 120 && historyPaging.hasMoreAfter && !historyPaging.loadingAfter) {
      void loadNewerHistory();
    }
  }, [
    historyPaging.hasMoreAfter,
    historyPaging.hasMoreBefore,
    historyPaging.loadingAfter,
    historyPaging.loadingBefore,
    isNearBottomRef,
    scrollRef
  ]);

  const autoFillRef = useRef<{ sessionId: string | null; pages: number }>({
    sessionId: null,
    pages: 0
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !sessionReady) return;
    if (autoFillRef.current.sessionId !== currentSessionId) {
      autoFillRef.current = { sessionId: currentSessionId, pages: 0 };
    }
    if (autoFillRef.current.pages >= 4) return;
    if (!historyPaging.hasMoreBefore || historyPaging.loadingBefore) return;
    // oxlint-disable-next-line arden/source-contracts -- scroll-fill check, not a fold
    if (el.scrollHeight > el.clientHeight + 160) return;
    autoFillRef.current.pages += 1;
    void loadOlderHistory();
  }, [
    order.length,
    sessionReady,
    currentSessionId,
    historyPaging.hasMoreBefore,
    historyPaging.loadingBefore,
    scrollRef
  ]);

  const seenLastIdRef = useRef<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  const onPillClick = useCallback(() => {
    setUnreadCount(0);
    jumpToLatest("instant");
  }, []);

  const transcriptDisplay = useStore((s) => s.transcriptDisplay);
  const undisplayedMessages = useStore(
    useShallow((s) =>
      order.map((id) => (s.transcriptDisplay.has(id) ? undefined : s.messages.get(id)))
    )
  );
  const automationContentFlags = useStore(
    useShallow((s) =>
      order.map((id) => {
        const message = s.messages.get(id);
        return message?.role === "automation" && message.content.trim().length > 0;
      })
    )
  );
  const {
    roles,
    durableTurnIds,
    metaFlags,
    startsTurnFlags,
    automationPromptFlags,
    arrivalFlags,
    contentFlags,
    correspondenceFlags
  } = useMemo(() => {
    const roles: Array<Role | null> = [];
    const durableTurnIds: Array<string | null> = [];
    const metaFlags: boolean[] = [];
    const startsTurnFlags: boolean[] = [];
    const automationPromptFlags: boolean[] = [];
    const arrivalFlags: boolean[] = [];
    const contentFlags: string[] = [];
    const correspondenceFlags: boolean[] = [];
    for (const [index, id] of order.entries()) {
      const message = undisplayedMessages[index];
      const meta =
        transcriptDisplay.get(id) ?? (message ? transcriptDisplayMeta(message) : undefined);
      roles.push(meta?.role ?? null);
      durableTurnIds.push(meta?.turnId ?? null);
      metaFlags.push(meta?.isMeta ?? false);
      startsTurnFlags.push(meta?.startsTurn ?? true);
      automationPromptFlags.push(
        meta?.role === "automation" && automationContentFlags[index] === true
      );
      arrivalFlags.push(meta?.isArrival ?? false);
      contentFlags.push(meta?.hasAssistantText ? "x" : "");
      correspondenceFlags.push(meta?.isCorrespondence ?? false);
    }
    return {
      roles,
      durableTurnIds,
      metaFlags,
      startsTurnFlags,
      automationPromptFlags,
      arrivalFlags,
      contentFlags,
      correspondenceFlags
    };
  }, [order, transcriptDisplay, undisplayedMessages, automationContentFlags]);
  const showReasoning = useStore((s) => s.prefs.showReasoning);
  const visibleOrder = useMemo(
    () =>
      visibleMessageIds({
        ids: order,
        roles,
        metaFlags,
        startsTurnFlags,
        contents: contentFlags,
        showReasoning,
        correspondenceFlags
      }),
    [order, roles, metaFlags, startsTurnFlags, contentFlags, showReasoning, correspondenceFlags]
  );

  const hostingTurns = useTurnsHostingBlocks();
  const blockLayout = useChatWork(
    useShallow((work) => [work?.drawn, work?.proposals, work?.heldApart] as const)
  );
  const layoutContent = useMemo(
    () => ({ display: transcriptDisplay, blocks: blockLayout }),
    [transcriptDisplay, blockLayout]
  );
  const selectSegments = useMemo(() => createMessageSegmentsSelector(), []);
  const segments = useMemo(
    () =>
      selectSegments(
        {
          ids: order,
          roles,
          turnIds: durableTurnIds,
          metaFlags,
          startsTurnFlags,
          automationPromptFlags,
          arrivalFlags,
          visibleIds: visibleOrder
        },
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
      roles,
      durableTurnIds,
      metaFlags,
      startsTurnFlags,
      automationPromptFlags,
      arrivalFlags,
      visibleOrder
    ]
  );
  const displaySegments = useMemo(
    () =>
      segments.filter((segment) =>
        messageSegmentHasContent(segment, transcriptDisplay, hostingTurns)
      ),
    [segments, transcriptDisplay, hostingTurns]
  );
  const livePhase = useMemo(() => {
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
            (entry) => entry.kind === "message" && entry.id === answerId
          )
        };
  }, [running, currentTurnId, segments, transcriptDisplay]);

  const reportOwners = useStore(
    useShallow((state) =>
      displaySegments.map((segment) => state.messages.get(segment.userId ?? segment.turnId ?? ""))
    )
  );
  const firstSourceFocusId = useMemo(
    () => firstMessageIdInSourceFocus(order, transcriptDisplay, sourceFocus, currentSessionId),
    [currentSessionId, order, sourceFocus, transcriptDisplay]
  );

  const continuity = useContinuityLane(currentSessionId);
  const newLineKey =
    continuity.newLineBefore === null || isHost(continuity.newLineBefore)
      ? null
      : continuity.newLineBefore.key;
  const selectRuns = useMemo(() => createSenderRunsSelector(), []);
  const runs = useMemo(
    () => selectRuns(displaySegments.map((segment) => ({ key: messageSegmentKey(segment) }))),
    [displaySegments, selectRuns]
  );

  const unreadOrder = useMemo(
    () => drawnRowOrder(runs, displaySegments, visibleOrder),
    [runs, displaySegments, visibleOrder]
  );
  useEffect(() => {
    const lastId = unreadOrder[unreadOrder.length - 1] ?? null;
    if (following) {
      seenLastIdRef.current = lastId;
      // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the unread count is measured against refs after the rows land
      if (unreadCount !== 0) setUnreadCount(0);
      return;
    }
    if (!seenLastIdRef.current) {
      seenLastIdRef.current = lastId;
      return;
    }
    const seenIdx = unreadOrder.indexOf(seenLastIdRef.current);
    if (seenIdx === -1) {
      seenLastIdRef.current = lastId;
      if (unreadCount !== 0) setUnreadCount(0);
      return;
    }
    const tail = unreadOrder.length - 1 - seenIdx;
    if (tail !== unreadCount) setUnreadCount(tail);
  }, [unreadOrder, following, unreadCount]);

  const activeTurnIndex = useMemo(
    () =>
      currentTurnId === null
        ? -1
        : runs.findIndex((run) =>
            run.indexes.some((index) => displaySegments[index]?.turnId === currentTurnId)
          ),
    [currentTurnId, runs, displaySegments]
  );
  const rows = useSegmentRhythm({
    runs,
    displaySegments,
    reportOwners,
    hostingTurns,
    running,
    currentTurnId,
    transcriptDisplay
  });
  const virtualEntries = useMemo(
    () =>
      runs.map((run, index) => ({
        key: run.key,
        gapBefore: rows.gapBeforeAt(index),
        blockKeys: run.indexes.flatMap((at) => {
          const segment = displaySegments[at];
          return segment ? [messageSegmentKey(segment)] : [];
        })
      })),
    [runs, rows, displaySegments]
  );
  const segmentIndexByTurn = useMemo(
    () => chatTurnRows({ runs, segments: displaySegments }),
    [runs, displaySegments]
  );
  const newLineBefore = continuity.newLineBefore;
  const newLinePlace = newLineBefore === null ? null : newLineBefore.place;
  const host: MarkerHost | null =
    continuity.newLineBefore !== null && isHost(continuity.newLineBefore)
      ? continuity.newLineBefore
      : null;
  const hostSegmentIndex =
    host !== null && host.place.kind === "segment"
      ? (segmentIndexByTurn.get(host.place.turnKey) ?? -1)
      : -1;
  const lastIndex = runs.length - 1;
  const newLineLanding: Landing = useMemo(() => {
    if (newLinePlace === null) return NO_LANDING;
    return landingSegment(newLinePlace, segmentIndexByTurn, lastIndex);
  }, [newLinePlace, segmentIndexByTurn, lastIndex]);
  const mark = useMemo(
    () => ({ before: newLineKey, label: continuity.newLineLabel }),
    [newLineKey, continuity.newLineLabel]
  );

  const { entryDestination, sourceDestination, indexForMessage } = useChatEntryDestination({
    currentSessionId,
    sessionReady,
    sourceFocus,
    firstSourceFocusId,
    runs,
    displaySegments,
    continuityReady: continuity.ready,
    newLineLanding,
    newLineKey
  });
  const {
    segments: windowSegments,
    firstIndex,
    keyAt,
    attachWindow
  } = useChatWindow({
    sessionId: currentSessionId,
    entries: virtualEntries,
    layoutContent,
    engine,
    pinnedKey: running && activeTurnIndex >= 0 ? runs[activeTurnIndex]?.key : undefined,
    opening:
      entryDestination.kind === "target" && entryDestination.index !== undefined
        ? { kind: "row", index: entryDestination.index }
        : TAIL_OPENING
  });
  const waitsForData =
    !sessionReady ||
    entryDestination.kind === "pending" ||
    entryDestination.kind === "navigation-loading";
  const [opened, setOpened] = useState(false);
  if (!opened && !waitsForData) setOpened(true);
  const transcriptSlot = useLoadingSlot(currentSessionId !== null && !syncFailed && !opened);
  const entryKeyRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (entryKeyRef.current !== undefined || waitsForData) return;
    if (entryDestination.kind === "navigation-pending") {
      entryDestination.onAbandon();
      return;
    }
    entryKeyRef.current = entryDestination.kind === "target" ? entryDestination.key : "";
    if (entryDestination.kind !== "target") return;
    engine.land({
      ...entryDestination.land,
      motion: "instant",
      opening: true,
      onUnavailable: () => {
        entryDestination.land.onInterrupted?.();
        engine.follow({ motion: "instant" });
      }
    });
  }, [engine, entryDestination, waitsForData]);

  const placed = sessionReady && opened && !transcriptSlot.holding;
  useChatOpenPaint({
    sessionId: currentSessionId,
    sessionReady,
    positioned: opened,
    placed,
    following,
    scrollRef
  });
  const firstDrawn = firstIndex ?? -1;
  useLayoutEffect(() => {
    firstDrawnRef.current = firstDrawn;
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (!placed || !el || olderPageFailedRef.current || firstDrawn !== 0) return;
    if (
      shouldLoadOlderPage({
        hasMoreBefore: historyPaging.hasMoreBefore,
        loadingBefore: historyPaging.loadingBefore,
        firstDrawnIndex: firstDrawn,
        scrollTopPx: el.scrollTop,
        nearTail: isNearBottom
      })
    ) {
      loadOlderHistory().catch(() => {
        olderPageFailedRef.current = true;
      });
    }
  }, [
    firstDrawn,
    historyPaging.hasMoreBefore,
    historyPaging.loadingBefore,
    isNearBottom,
    placed,
    scrollRef
  ]);
  useAcknowledgeContinuity(continuity, scrollRef, placed);

  useEffect(() => {
    if (
      entryKeyRef.current === undefined ||
      !sourceFocus ||
      sourceFocus.sessionId !== currentSessionId ||
      sourceFocus.phase !== "ready" ||
      entryKeyRef.current === `source:${sourceFocus.nonce}`
    )
      return;
    if (!sourceDestination) {
      abandonMessageJump(sourceFocus);
      return;
    }
    return engine.land({ ...sourceDestination, motion: "glide" });
  }, [currentSessionId, engine, sourceDestination, sourceFocus]);

  const renderSegment = (index: number, key: string) => {
    const run = runs[index];
    if (!run) return null;
    return (
      <TurnBoundary key={key} turnKey={key}>
        <div
          data-report-block={rows.startsReportAt(index) ? "true" : undefined}
          data-chat-segment-index={index}
          data-gap-before={rows.gapBeforeAt(index)}
        >
          <TranscriptRun run={run} segments={displaySegments} onManualResize={engine.hold} />
          {index === hostSegmentIndex && !(running && index === activeTurnIndex) && (
            <NewLine label={continuity.newLineLabel} />
          )}
        </div>
      </TurnBoundary>
    );
  };

  return (
    <div className="board-chat__messages absolute inset-0 @container">
      <ChatLanding
        segmentIndexByTurn={segmentIndexByTurn}
        scrollRef={scrollRef}
        engine={engine}
        indexForMessage={indexForMessage}
        keyAt={keyAt}
      />
      <SelectionReplyPill scrollRef={scrollRef} />
      <MessageActionsHost scrollRef={scrollRef} />
      <LoadingMark
        shown={transcriptSlot.shown}
        label="Loading the chat…"
        spaceKey={spaceKey}
        fill
      />
      <EdgeScroll
        ref={attachScroller}
        onScroll={handleScroll}
        data-entry={placed || currentSessionId === null ? undefined : "placing"}
        {...CHAT_BOTTOM_READER}
        className="board-chat__scroll"
      >
        <ActivityLane
          ref={attachContent}
          className="board-chat__lane reading-column min-w-0 flex flex-col"
          activity={
            sessionReady &&
            (running || compacting ? (
              <LiveTraceRow
                turnChildIds={livePhase?.itemIds ?? NO_IDS}
                answering={livePhase?.answering ?? false}
              />
            ) : (
              <DelegatedWorkRow sessionId={currentSessionId} mirror />
            ))
          }
        >
          <ContinuityMark value={mark}>
            {sessionReady && visibleOrder.length > 0 && historyPaging.loadingBefore && (
              <Marker variant="separator" role="status" className="my-2">
                <MarkerIcon>
                  <LoadingOrb spaceKey={spaceKey} size={ICON.SM} />
                </MarkerIcon>
                <MarkerContent>Loading earlier messages…</MarkerContent>
              </Marker>
            )}
            {sessionReady && !historyPaging.hasMoreBefore && <ForkedFromRow />}
            {sessionReady && !historyPaging.hasMoreBefore && <ThreadFromRow />}
            {sessionReady && <ChatHeadAsks />}
            {sessionReady && <ChatProposals at={PROPOSALS_HEAD} />}
            {sessionReady && host?.place.kind === "head" && (
              <NewLine label={continuity.newLineLabel} />
            )}
            {sessionReady && (
              <div ref={attachWindow} className="flex flex-col">
                {windowSegments.map((segment) =>
                  segment.kind === "spacer" ? (
                    <div
                      key={segment.key}
                      aria-hidden
                      className="flex-none"
                      style={{ height: segment.heightPx }}
                    />
                  ) : (
                    <ChatRow
                      key={segment.key}
                      rowKey={segment.key}
                      gap={segment.gap}
                      joinAbove={segment.joinAbove}
                      joinBelow={segment.joinBelow}
                      observe={engine.observe}
                    >
                      {renderSegment(segment.index, segment.key)}
                    </ChatRow>
                  )
                )}
              </div>
            )}
            {empty && <div className="chat-empty" aria-hidden />}
          </ContinuityMark>
        </ActivityLane>
      </EdgeScroll>
      <AnimatePresence>
        {!following && order.length > 0 && (
          <motion.button
            key="jump-to-latest"
            ref={readChatBottom}
            {...CHAT_BOTTOM_READER}
            type="button"
            onClick={onPillClick}
            initial={POSE_PORTALED_POPOVER_IN}
            animate={POSE_PORTALED_POPOVER_VISIBLE}
            exit={{ ...POSE_PORTALED_POPOVER_OUT, transition: EXIT_FAST }}
            transition={POPOVER_ENTER_TRANSITION}
            aria-label={
              unreadCount > 0
                ? `${countOf(unreadCount, "new message")} — jump to latest`
                : "Scroll to bottom"
            }
            style={{ bottom: "calc(var(--chat-bottom-h, 96px) + 12px)" }}
            className={clsx(
              "board-chat__jump absolute -translate-x-1/2 z-[var(--z-sticky)] inline-flex items-center justify-center h-7.5 overflow-hidden transition-[background-color,color,scale] duration-check ease-out active:scale-[0.97]",
              unreadCount > 0 ? "board-chat__jump--unread pl-2.5 pr-3" : "w-8"
            )}
          >
            <BlurSwap swapKey={unreadCount > 0 ? "unread" : "chevron"}>
              {unreadCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                  <ChevronDown size={ICON.MD} />
                  <span className="tabular-nums">{unreadCount} new</span>
                </span>
              ) : (
                <ChevronDown size={ICON.MD} />
              )}
            </BlurSwap>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
