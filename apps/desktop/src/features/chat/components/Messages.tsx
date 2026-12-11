import { liveTurnPhase } from "@/features/chat/lib/turnPhases";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { TAIL_OPENING, chatTurnRows } from "@/features/chat/lib/chatVirtualizer";
import {
  shouldLoadOlderPage,
  useChatEntryDestination,
  useChatOpenPaint,
  useChatSegments,
  useSegmentRhythm,
  useUnreadCount
} from "@/features/chat/hooks/useChatTranscript";
import { abandonMessageJump, jumpToLatest } from "@/actions/messageJump";
import { useCallback, useMemo, useRef, useState } from "react";
import { recordRender } from "@/lib/dom/devRenderCounts";
import { AnimatePresence, motion } from "motion/react";
import clsx from "clsx";
import { ChevronDown } from "@/components/icons";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import { selectCurrentSessionRunning } from "@/stores/run-lifecycle";
import { messageSegmentKey } from "@/domain/chat/messageSegments";
import { createSenderRunsSelector } from "@/domain/chat/senderRuns";
import { chatTimeBreaks, formatChatTimeBreak, localDayStartMs } from "@/domain/chat/timeBreaks";
import { firstMessageIdInSourceFocus } from "@/domain/chat/messageSourceFocus";
import { loadNewerHistory, loadOlderHistory } from "@/actions/history";
import {
  ChatRow,
  ForkedFromRow,
  SelectionReplyPill,
  ThreadFromRow,
  TranscriptRun,
  TurnBoundary
} from "@/features/chat/components/CommunicationRow";
import { NewLine } from "@/features/chat/components/MessageActions";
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
import { useSwipeReply } from "@/features/chat/lib/useSwipeReply";
import { LiveTraceRow } from "@/features/chat/components/LiveTraceRow";
import { DelegatedWorkRow } from "@/features/chat/components/DelegatedWorkRow";
import { ICON } from "@/lib/theme/icons";
import { useChatWindow } from "@/features/chat/hooks/useChatWindow";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { selectChatEmpty } from "@/features/chat/lib/emptyChat";
import { ChatHeadAsks, ChatLanding } from "./ChatQuestions";
import { useChatWork } from "@/features/chat/components/chatQuestionHooks";
import { ContinuityMark } from "@/features/chat/lib/continuityMark";
import { landingSegment, type Landing } from "@/domain/chat/continuity";
import {
  isHost,
  useAcknowledgeContinuity,
  useContinuityLane,
  type MarkerHost
} from "@/features/chat/hooks/useContinuityLane";
import { useLatest } from "@/lib/react/useLatest";
import { useSessionSyncFailed } from "@/session-sync/useSessionSync";
import { countOf } from "@arden-hq/std/count";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { CHAT_BOTTOM_READER } from "@/components/ui/chatBottomReader";
import { readChatBottom } from "@/features/chat/lib/messageShared";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { CHAT_ENTRY_PLACING } from "@/lib/dom/chatOpenPerformance";

const NO_LANDING: Landing = { kind: "none" };
const NO_IDS: readonly string[] = [];

export function Messages(): React.JSX.Element {
  recordRender("Messages");
  const order = useStore((s) => s.order);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const spaceKey = useStore((s) => selectSessionSpaceKey(s, s.currentSessionId));
  const historyLoadedFor = useStore((s) => s.sessionView.historyLoadedFor);
  const canonicalHistoryRequired = useStore((s) => s.sessionView.canonicalHistoryRequired);
  const syncFailed = useSessionSyncFailed({ sessionId: currentSessionId });
  const sourceFocus = useStore((s) => s.sourceFocus);
  const running = useStore(selectCurrentSessionRunning);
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
  const emptyRef = useRef<HTMLDivElement>(null);
  useAfterLayout(() => {
    if (!empty) return;
    const marker = emptyRef.current;
    const content = marker?.parentElement;
    const stage = marker?.closest<HTMLElement>(".board-chat__stage");
    if (!marker || !content || !stage) return;
    const sync = () => {
      if (hasPrecedingLaneContent(marker)) {
        stage.removeAttribute("data-centered-empty");
        return;
      }
      if (stage.getAttribute("data-centered-empty") !== "true") {
        stage.setAttribute("data-centered-empty", "true");
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(content, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      stage.removeAttribute("data-centered-empty");
    };
  }, [empty]);
  const { engine, view, scrollRef, attachScroller } = useScrollEngine();
  useSwipeReply(scrollRef);
  const { attachContent } = engine;
  const { following, nearTail: isNearBottom } = view;
  const isNearBottomRef = useLatest(isNearBottom);

  const olderPageFailedRef = useRef(false);

  const autoFillRef = useRef<{ sessionId: string | null; pages: number }>({
    sessionId: null,
    pages: 0
  });
  useAsyncWork(() => {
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

  const onPillClick = useCallback(() => jumpToLatest("instant"), []);

  const transcriptDisplay = useStore((s) => s.transcriptDisplay);
  const { visibleOrder, hostingTurns, segments, displaySegments } = useChatSegments({
    order,
    transcriptDisplay,
    running,
    currentTurnId
  });
  const blockLayout = useChatWork(useShallow((work) => [work?.drawn, work?.heldApart] as const));
  const layoutContent = useMemo(
    () => ({ display: transcriptDisplay, blocks: blockLayout }),
    [transcriptDisplay, blockLayout]
  );
  const livePhase = useMemo(
    () => liveTurnPhase({ running, currentTurnId, segments, transcriptDisplay }),
    [running, currentTurnId, segments, transcriptDisplay]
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
  const timeBreaks = useMemo(
    () => chatTimeBreaks({ runs, segments: displaySegments, display: transcriptDisplay }),
    [runs, displaySegments, transcriptDisplay]
  );
  const [dayAnchor, setDayAnchor] = useState(() => localDayStartMs(Date.now()));
  useVisibilityPoll(
    () => {
      const next = localDayStartMs(Date.now());
      setDayAnchor((current) => (current === next ? current : next));
    },
    60_000,
    { runNow: false }
  );

  const unreadCount = useUnreadCount({ runs, displaySegments, visibleOrder, following });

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
    hostingTurns,
    running,
    currentTurnId,
    transcriptDisplay,
    timeBreaks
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
    scrollRef,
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
  const [opened, setOpened] = useState(!waitsForData);
  if (!opened && !waitsForData) setOpened(true);
  const transcriptSlot = useLoadingSlot(currentSessionId !== null && !syncFailed && !opened);
  const entryKeyRef = useRef<string | undefined>(undefined);
  useAfterLayout(() => {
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
  const firstDrawn = firstIndex;
  useChatOpenPaint({
    sessionId: currentSessionId,
    sessionReady,
    positioned: opened,
    placed,
    following,
    scrollRef
  });
  const tryLoadOlder = useCallback(() => {
    const el = scrollRef.current;
    if (!el || olderPageFailedRef.current) return;
    if (
      shouldLoadOlderPage({
        hasMoreBefore: historyPaging.hasMoreBefore,
        loadingBefore: historyPaging.loadingBefore,
        firstDrawnIndex: firstDrawn,
        scrollTopPx: el.scrollTop,
        nearTail: isNearBottomRef.current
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
    isNearBottomRef,
    scrollRef
  ]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    olderPageFailedRef.current = false;
    tryLoadOlder();
    if (
      el.scrollHeight - el.clientHeight - el.scrollTop < 120 &&
      historyPaging.hasMoreAfter &&
      !historyPaging.loadingAfter
    ) {
      void loadNewerHistory();
    }
  }, [historyPaging.hasMoreAfter, historyPaging.loadingAfter, scrollRef, tryLoadOlder]);

  useAsyncWork(() => {
    if (placed && firstDrawn === 0) tryLoadOlder();
  }, [firstDrawn, isNearBottom, placed, tryLoadOlder]);
  useAcknowledgeContinuity(continuity, scrollRef, placed);

  useAfterLayout(() => {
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
    const timeBreakAt = timeBreaks.get(key);
    return (
      <TurnBoundary key={key} turnKey={key}>
        <div
          data-report-block={rows.startsReportAt(index) ? "true" : undefined}
          data-chat-segment-index={index}
          data-gap-before={rows.gapBeforeAt(index)}
        >
          {timeBreakAt !== undefined && <TimeBreak at={timeBreakAt} now={dayAnchor} />}
          <TranscriptRun run={run} segments={displaySegments} />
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
        data-entry={placed || currentSessionId === null ? undefined : CHAT_ENTRY_PLACING}
        look="transcript"
      >
        <ActivityLane
          ref={attachContent}
          className="board-chat__lane reading-column min-w-0 flex flex-col"
          data-inset="lane"
          activity={
            sessionReady && (
              <AnimatePresence mode="wait" initial={false}>
                {running || compacting ? (
                  <LiveTraceRow
                    key="live"
                    turnChildIds={livePhase?.itemIds ?? NO_IDS}
                    answering={livePhase?.answering ?? false}
                    answerId={livePhase?.answerId ?? null}
                  />
                ) : (
                  <DelegatedWorkRow key="delegated" sessionId={currentSessionId} mirror />
                )}
              </AnimatePresence>
            )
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
            {empty && <div ref={emptyRef} className="chat-empty" aria-hidden />}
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
                ? `${countOf(unreadCount, "new message")}, jump to latest`
                : "Scroll to bottom"
            }
            style={{
              bottom: "calc(var(--chat-bottom-h, 96px) + var(--chat-dock-h, 0px) + 12px)"
            }}
            className={clsx(
              "board-chat__jump absolute -translate-x-1/2 z-[var(--z-sticky)] inline-flex items-center justify-center h-7.5 overflow-hidden transition-[background-color,color,scale] duration-check ease-out active:scale-[0.97]",
              unreadCount > 0 ? "board-chat__jump--unread pl-2.5 pr-3" : "w-8"
            )}
          >
            <BlurSwap swapKey={unreadCount > 0 ? "unread" : "chevron"}>
              {unreadCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-fixed-label leading-[calc(1.25/0.875)] font-medium">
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

function TimeBreak({ at, now }: { readonly at: number; readonly now: number }) {
  const label = formatChatTimeBreak(at, now);
  if (!label) return null;
  return (
    <Marker variant="time" data-time-break="">
      <MarkerContent>
        <time dateTime={new Date(at).toISOString()}>{label}</time>
      </MarkerContent>
    </Marker>
  );
}

function hasPrecedingLaneContent(marker: HTMLElement): boolean {
  for (
    let sibling = marker.previousElementSibling;
    sibling !== null;
    sibling = sibling.previousElementSibling
  ) {
    for (let node = sibling.firstChild; node !== null; node = node.nextSibling) {
      if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) return true;
    }
  }
  return false;
}
