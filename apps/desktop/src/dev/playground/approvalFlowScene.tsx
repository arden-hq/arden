import { Fragment, useRef, useState, type Ref, type RefObject } from "react";
import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import type { ApprovalDecision } from "@/actions/approvals";
import { ArrowDown02, RotateCcw } from "@/components/icons";
import { ComposerStack, ComposerWrap } from "@/components/layout/ComposerLayout";
import { SurfaceHead } from "@/components/layout/Layout";
import { SurfaceKindContext } from "@/components/layout/surfaceKindContext";
import { Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { PopPresence } from "@/components/ui/PopPresence";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";
import { useMergedRef } from "@/hooks/useMergedRef";
import { withCssVars } from "@/lib/dom/cssVars";
import { after, afterFrames, type Cancel } from "@/lib/dom/schedule";
import { DISTANCE, EASE_OUT, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import {
  useAfterLayout,
  useIntersectionObserver,
  useResizeObserver
} from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import { ICON } from "@/lib/theme/icons";
import {
  APPROVALS_ONE,
  APPROVALS_TWO,
  EARLIER_TURNS,
  REPLY_PRESET,
  TURN_MARK,
  askText,
  commentaryText,
  decisionOf,
  receiptStatus,
  replyText,
  useApprovalScript,
  type DemoApproval,
  type ReplyMode
} from "./approvalFlowFixtures";
import {
  DemoApprovalCard,
  DemoAssistant,
  DemoComposer,
  DemoReceipt,
  DemoUser,
  LiveRow,
  SettledTurn
} from "./approvalFlowParts";
import type { PlaygroundScene } from "./scenes";

const STAGE_WIDTH = 468;
const STAGE_HEIGHT = 760;
const SHIFT_WATCH_MS = 2000;
const DOCK_CLEAR_PX = 8;
const DOCK_LIFT_PX = 8;
const TRANSCRIPT_END_PX = 20;
const PLACE_MS = 1500;
const RECEIPT_HEIGHT_PX = 40;
const SHADOW_ROOM_PX = 32;
const CARD_RADIUS_PX = 20;
const CALLED_MS = 700;
const CARD_SEEN_RATIO = 0.9;

function observeBoundaries(node: HTMLElement | null): (() => void) | undefined {
  return node === null ? undefined : observeChatSurfaceBoundaries(node);
}

function useTranscriptFloor({
  scroll,
  lane,
  room
}: {
  readonly scroll: RefObject<HTMLDivElement | null>;
  readonly lane: RefObject<HTMLDivElement | null>;
  readonly room: number;
}): { readonly floor: number; readonly release: () => void } {
  const [floor, setFloor] = useState(0);
  const floorRef = useRef(0);
  const roomRef = useLatest(room);
  const placing = useRef(true);

  const pin = () => {
    const scroller = scroll.current;
    if (placing.current && scroller)
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
  };
  const fit = () => {
    const box = lane.current;
    if (!box) return;
    const need = Math.ceil(box.getBoundingClientRect().height + roomRef.current);
    if (need > floorRef.current) {
      floorRef.current = need;
      setFloor(need);
    }
    pin();
  };

  useResizeObserver(lane, fit, [], { immediate: true });
  useAfterLayout(fit, [room]);
  useAfterLayout(pin, [floor]);
  useOnMount(() => after(PLACE_MS, () => (placing.current = false)));

  return { floor, release: () => (placing.current = false) };
}

function useShiftMeter(
  scroll: RefObject<HTMLDivElement | null>,
  anchor: RefObject<HTMLElement | null>
): { readonly shift: number | undefined; readonly arm: () => void } {
  const [shift, setShift] = useState<number | undefined>(undefined);
  const stop = useRef<Cancel | undefined>(undefined);
  const arm = () => {
    const scroller = scroll.current;
    const mark = anchor.current;
    if (!scroller || !mark) return;
    const at = () => mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const start = at();
    const until = performance.now() + SHIFT_WATCH_MS;
    let worst = 0;
    const sample = () => {
      worst = Math.max(worst, Math.abs(at() - start));
      if (performance.now() < until) stop.current = afterFrames(1, sample);
      else setShift(Math.round(worst * 10) / 10);
    };
    stop.current?.();
    stop.current = afterFrames(1, sample);
  };
  useOnMount(() => () => stop.current?.());
  return { shift, arm };
}

function DockedCard({
  approval,
  index,
  total,
  onDecision,
  onHeight,
  reduced
}: {
  readonly approval: DemoApproval;
  readonly index: number;
  readonly total: number;
  readonly onDecision: (decision: ApprovalDecision) => void;
  readonly onHeight: (height: number) => void;
  readonly reduced: boolean;
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useResizeObserver(
    box,
    () => {
      if (box.current) onHeight(box.current.offsetHeight);
    },
    [],
    { immediate: true }
  );
  const [live, setLive] = useState(true);
  return (
    <motion.div
      ref={box}
      className="absolute inset-x-0 bottom-[calc(100%+var(--space-2))] origin-bottom [will-change:transform,opacity]"
      initial={{ opacity: 0, y: DISTANCE.contentSwap, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{
        opacity: 0,
        y: DISTANCE.contentSwap,
        scale: 0.985,
        transition: { duration: reduced ? MOTION.reduced : MOTION.base, ease: EASE_OUT }
      }}
      transition={reduced ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
    >
      <section aria-label="Approval required" className="board-approval-stack">
        <DemoApprovalCard
          approval={approval}
          index={index}
          total={total}
          live={live}
          onDecision={(decision) => {
            setLive(false);
            onDecision(decision);
          }}
        />
      </section>
    </motion.div>
  );
}

function InlineCard({
  ref,
  approval,
  index,
  total,
  onDecision,
  reduced
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly approval: DemoApproval;
  readonly index: number;
  readonly total: number;
  readonly onDecision: (decision: ApprovalDecision) => void;
  readonly reduced: boolean;
}): React.JSX.Element {
  const own = useRef<HTMLDivElement>(null);
  const attach = useMergedRef(own, ref);
  const [height, setHeight] = useState(0);
  useResizeObserver(
    own,
    () => {
      if (own.current) setHeight(own.current.offsetHeight);
    },
    [],
    { immediate: true }
  );
  const [live, setLive] = useState(true);
  const kept = Math.max(0, height - RECEIPT_HEIGHT_PX);
  return (
    <motion.div
      ref={attach}
      className="origin-top [will-change:transform,opacity]"
      initial={{ opacity: 0, y: DISTANCE.entry }}
      animate={{
        opacity: 1,
        y: 0,
        clipPath: `inset(-${SHADOW_ROOM_PX}px -${SHADOW_ROOM_PX}px -${SHADOW_ROOM_PX}px -${SHADOW_ROOM_PX}px round ${CARD_RADIUS_PX}px)`
      }}
      exit={{
        opacity: 0,
        clipPath: `inset(-${SHADOW_ROOM_PX}px -${SHADOW_ROOM_PX}px ${kept}px -${SHADOW_ROOM_PX}px round ${CARD_RADIUS_PX}px)`,
        transition: { duration: reduced ? MOTION.reduced : MOTION.base, ease: EASE_OUT }
      }}
      transition={reduced ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
    >
      <DemoApprovalCard
        approval={approval}
        index={index}
        total={total}
        live={live}
        onDecision={(decision) => {
          setLive(false);
          onDecision(decision);
        }}
      />
    </motion.div>
  );
}

type Variant = "dock" | "inline";

function ApprovalChatDemo({
  variant,
  count,
  replyMode,
  onCount,
  onReplyMode,
  onReset
}: {
  readonly variant: Variant;
  readonly count: 1 | 2;
  readonly replyMode: ReplyMode;
  readonly onCount: (count: 1 | 2) => void;
  readonly onReplyMode: (mode: ReplyMode) => void;
  readonly onReset: () => void;
}): React.JSX.Element {
  const reduced = useReducedMotionConfig() ?? false;
  const script = useApprovalScript(count === 2 ? APPROVALS_TWO : APPROVALS_ONE);
  const { approvals, step, settlements } = script;

  const scrollRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const [bottomHeight, setBottomHeight] = useState(0);
  useResizeObserver(
    stackRef,
    () => {
      if (stackRef.current) setBottomHeight(stackRef.current.offsetHeight);
    },
    [],
    { immediate: true }
  );

  const [dockHeight, setDockHeight] = useState(0);
  const asking = step.kind === "asking" ? step : undefined;
  const pending = asking === undefined ? undefined : approvals[asking.index];
  const room =
    variant === "dock" && pending !== undefined
      ? Math.max(0, dockHeight + DOCK_LIFT_PX + DOCK_CLEAR_PX - TRANSCRIPT_END_PX)
      : 0;
  const transcript = useTranscriptFloor({ scroll: scrollRef, lane: laneRef, room });
  const meter = useShiftMeter(scrollRef, anchorRef);

  const [cardSeen, setCardSeen] = useState(true);
  useIntersectionObserver(
    () => [cardRef.current?.querySelector("[data-card-actions]") ?? cardRef.current],
    (entries) => {
      const entry = entries.at(-1);
      if (entry) setCardSeen(entry.isIntersecting && entry.intersectionRatio >= CARD_SEEN_RATIO);
    },
    () => ({
      root: scrollRef.current,
      rootMargin: `0px 0px -${bottomHeight}px 0px`,
      threshold: [0, CARD_SEEN_RATIO]
    }),
    [variant, asking?.index, bottomHeight],
    { enabled: variant === "inline" && pending !== undefined }
  );

  const decide = (index: number, decision: ApprovalDecision) => {
    transcript.release();
    meter.arm();
    script.decide(index, decisionOf(decision));
  };

  const reply = (text: string) => {
    if (pending === undefined || text.trim() === "") return false;
    transcript.release();
    meter.arm();
    return script.reply(text, replyMode);
  };

  const review = () => {
    const card = cardRef.current;
    if (!card) return;
    card.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" });
    const called = card.querySelector(".board-approval-card");
    called?.classList.add("is-called");
    after(CALLED_MS, () => called?.classList.remove("is-called"));
  };

  const working = step.kind !== "done";
  const showJump = variant === "inline" && pending !== undefined && !cardSeen;
  const receipts = settlements.flatMap((settlement, index) => {
    const approval = approvals[index];
    return approval === undefined ? [] : [{ approval, settlement, index }];
  });
  let shiftText = "–";
  if (meter.shift !== undefined) shiftText = `${meter.shift} px`;

  return (
    <div className="grid w-fit gap-3 p-3 rounded-card bg-sunken">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" active={count === 1} onClick={() => onCount(1)}>
            1 approval
          </Button>
          <Button size="sm" variant="ghost" active={count === 2} onClick={() => onCount(2)}>
            2 approvals
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={clsx(
              "text-metadata tabular-nums",
              meter.shift !== undefined && meter.shift > 0.5 ? "text-bad" : "text-muted"
            )}
            title="Largest movement of earlier messages after the last decision"
          >
            Shift {shiftText}
          </span>
          <Button size="sm" variant="ghost" onClick={onReset}>
            <RotateCcw size={ICON.SM} />
            Reset
          </Button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1">
          <span className="px-1 text-metadata text-muted">Reply shows as</span>
          <Button
            size="sm"
            variant="ghost"
            active={replyMode === "bubble"}
            onClick={() => onReplyMode("bubble")}
          >
            Message
          </Button>
          <Button
            size="sm"
            variant="ghost"
            active={replyMode === "note"}
            onClick={() => onReplyMode("note")}
          >
            Note on card
          </Button>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending === undefined}
          title={REPLY_PRESET}
          onClick={() => reply(REPLY_PRESET)}
        >
          Send a reply
        </Button>
      </div>

      <div
        className="relative overflow-hidden rounded-stage bg-bg shadow-[var(--stage-shadow)]"
        style={{ width: STAGE_WIDTH, height: STAGE_HEIGHT }}
      >
        <SurfaceKindContext value="bar">
          <div className="board-chat">
            <div className="board-chat__stage relative flex w-full flex-col">
              <div className="relative z-[var(--z-sticky)] flex-none">
                <SurfaceHead title="Q3 launch prep" />
              </div>
              <div className="board-chat__under">
                <div className="board-chat__body">
                  <div className="board-chat__messages absolute inset-0 @container">
                    <EdgeScroll
                      ref={scrollRef}
                      look="transcript"
                      onWheel={transcript.release}
                      style={withCssVars({ "--chat-bottom-h": `${bottomHeight}px` })}
                    >
                      <div style={{ minHeight: transcript.floor }}>
                        <ActivityLane
                          ref={laneRef}
                          className="board-chat__lane reading-column min-w-0 flex flex-col"
                          data-inset="lane"
                          activity={
                            <LiveRow
                              script={script}
                              onReview={variant === "inline" ? review : undefined}
                            />
                          }
                        >
                          <div ref={observeBoundaries} className="flex flex-col">
                            {EARLIER_TURNS.map((turn, index) => (
                              <div
                                key={turn.user}
                                className="chat-row"
                                data-gap={index === 0 ? "none" : "turn"}
                              >
                                <SettledTurn user={turn.user} answer={turn.answer} />
                              </div>
                            ))}
                            <div className="chat-row" data-gap="turn">
                              <section
                                className="board-turn"
                                data-active={working ? "true" : undefined}
                              >
                                <div
                                  className="board-phase relative"
                                  data-settled={!working || undefined}
                                >
                                  <DemoUser
                                    ref={anchorRef}
                                    text={askText(count)}
                                    mark={TURN_MARK}
                                  />
                                  <DemoAssistant
                                    text={commentaryText(count)}
                                    phase="commentary"
                                    mark={TURN_MARK}
                                  />
                                  {receipts.map(({ approval, settlement, index }) => (
                                    <Fragment key={approval.id}>
                                      <div className="relative z-[1]">
                                        <DemoReceipt
                                          approval={approval}
                                          settlement={settlement}
                                          status={receiptStatus(step, settlement, index)}
                                        />
                                      </div>
                                      {settlement.reply?.mode === "bubble" && (
                                        <DemoUser
                                          text={settlement.reply.text}
                                          mark={TURN_MARK}
                                          fresh
                                        />
                                      )}
                                    </Fragment>
                                  ))}
                                  {variant === "inline" && (
                                    <PopPresence>
                                      {asking !== undefined && pending !== undefined && (
                                        <InlineCard
                                          key={pending.id}
                                          ref={cardRef}
                                          approval={pending}
                                          index={asking.index}
                                          total={approvals.length}
                                          reduced={reduced}
                                          onDecision={(decision) => decide(asking.index, decision)}
                                        />
                                      )}
                                    </PopPresence>
                                  )}
                                  {step.kind === "done" && (
                                    <DemoAssistant
                                      text={replyText(approvals, settlements)}
                                      phase="final"
                                      mark={TURN_MARK}
                                      fresh
                                    />
                                  )}
                                </div>
                              </section>
                            </div>
                          </div>
                        </ActivityLane>
                      </div>
                    </EdgeScroll>
                    <AnimatePresence>
                      {showJump && (
                        <motion.button
                          key="jump-to-approval"
                          type="button"
                          onClick={review}
                          initial={{ opacity: 0, y: DISTANCE.popover, scale: 0.985 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{
                            opacity: 0,
                            y: DISTANCE.popover,
                            scale: 0.985,
                            transition: { duration: MOTION.snap, ease: EASE_OUT }
                          }}
                          transition={POPOVER_ENTER_TRANSITION}
                          style={{ bottom: `calc(${bottomHeight}px + var(--space-3))` }}
                          aria-label="Go to the approval"
                          className="board-chat__jump absolute -translate-x-1/2 z-[var(--z-sticky)] inline-flex items-center gap-1.5 h-7.5 pl-2.5 pr-3 overflow-hidden text-fixed-label leading-[calc(1.25/0.875)] font-medium text-ink transition-[background-color,color,scale] duration-check ease-out active:scale-[0.97]"
                        >
                          <span aria-hidden className="size-1.5 flex-none rounded-full bg-warn" />
                          Approval
                          <ArrowDown02 size={ICON.SM} aria-hidden className="text-muted" />
                        </motion.button>
                      )}
                    </AnimatePresence>
                  </div>

                  <div
                    ref={stackRef}
                    className="board-chat__bottom-stack absolute bottom-0 left-0 right-0 z-[var(--z-popover)]"
                  >
                    <ComposerStack>
                      <ComposerWrap>
                        <div className="relative">
                          {variant === "dock" && (
                            <AnimatePresence>
                              {asking !== undefined && pending !== undefined && (
                                <DockedCard
                                  key={pending.id}
                                  approval={pending}
                                  index={asking.index}
                                  total={approvals.length}
                                  reduced={reduced}
                                  onHeight={setDockHeight}
                                  onDecision={(decision) => decide(asking.index, decision)}
                                />
                              )}
                            </AnimatePresence>
                          )}
                          <DemoComposer
                            working={working}
                            pending={pending !== undefined}
                            onReply={reply}
                          />
                        </div>
                      </ComposerWrap>
                    </ComposerStack>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </SurfaceKindContext>
      </div>
    </div>
  );
}

function ApprovalFlowFrame({ variant }: { readonly variant: Variant }): React.JSX.Element {
  const [count, setCount] = useState<1 | 2>(1);
  const [run, setRun] = useState(0);
  const [replyMode, setReplyMode] = useState<ReplyMode>("bubble");
  return (
    <ApprovalChatDemo
      key={`${count}:${run}`}
      variant={variant}
      count={count}
      replyMode={replyMode}
      onCount={setCount}
      onReplyMode={setReplyMode}
      onReset={() => setRun((value) => value + 1)}
    />
  );
}

export const APPROVAL_FLOW_SCENE: PlaygroundScene = {
  id: "approval-flow",
  label: "Approval flow",
  frames: [
    {
      id: "overlay-dock",
      label: "Option A · Overlay dock",
      caption: "The card floats above the composer and leaves a receipt in the turn",
      bare: true,
      render: () => <ApprovalFlowFrame variant="dock" />
    },
    {
      id: "inline-morph",
      label: "Option B · Inline morph",
      caption: "The card sits in the turn and collapses into its receipt in place",
      bare: true,
      render: () => <ApprovalFlowFrame variant="inline" />
    }
  ]
};
