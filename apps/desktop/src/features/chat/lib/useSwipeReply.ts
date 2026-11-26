import { after, oncePerFrame, type Cancel } from "@/lib/dom/schedule";
import type { RefObject } from "react";
import { UI_ROLE } from "@/stores/message-types";
import { replyToMessage } from "@/features/chat/lib/messageActions";
import { slotIn, type HostedRow } from "@/features/chat/lib/messageRow";
import { isMomentumTail, MOMENTUM_SAMPLE_SIZE } from "@/features/chat/lib/trackpadMomentum";
import { hapticTickBridge, optionalWindowBridge } from "@/lib/desktop/bridge";
import { useSubscription } from "@/lib/react/useSubscription";

const ARM_PX = 64;
const DISARM_PX = 56;
const REACH_PX = ARM_PX + 32;
const AXIS_DECISION_PX = 6;
const RELEASE_IDLE_MS = 140;
const DESKTOP_RELEASE_FALLBACK_MS = 1000;
const REPLY_COOLDOWN_MS = 400;

const PHASE = {
  idle: "idle",
  deciding: "deciding",
  tracking: "tracking",
  ignored: "ignored"
} as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];

interface Row {
  readonly hosted: HostedRow;
  readonly message: HTMLElement;
  readonly box: HTMLElement;
  readonly cue: HTMLElement | null;
  readonly sign: 1 | -1;
}

const scrollsSideways = (target: Element, stop: Element): boolean => {
  for (let node: Element | null = target; node && node !== stop; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX))
      return true;
  }
  return false;
};

const rowAt = (target: EventTarget | null, scroller: Element): Row | null => {
  if (!(target instanceof Element) || scrollsSideways(target, scroller)) return null;
  const hosted = slotIn(target);
  const message = hosted?.slot.closest<HTMLElement>(".board-assistant, .board-user");
  const box = message?.querySelector<HTMLElement>(":scope > .layout-message-box");
  if (!hosted || !message || !box) return null;
  return {
    hosted,
    message,
    box,
    cue: box.querySelector<HTMLElement>(":scope > .layout-message-box__swipe-cue"),
    sign: hosted.role === UI_ROLE.user ? 1 : -1
  };
};

const offsetFor = (travel: number): number => {
  const excess = travel - ARM_PX;
  if (excess <= 0) return travel;
  const span = REACH_PX - ARM_PX;
  return ARM_PX + (excess * span) / (excess + span);
};

export function useSwipeReply(scrollRef: RefObject<HTMLElement | null>): void {
  useSubscription(() => {
    const desktop = optionalWindowBridge();
    const releaseIdleMs = desktop ? DESKTOP_RELEASE_FALLBACK_MS : RELEASE_IDLE_MS;
    let phase: Phase = "idle";
    let travel = 0;
    let cross = 0;
    let armed = false;
    let row: Row | null = null;
    let deltas: number[] = [];
    let quiet: Cancel | undefined;
    let quietMs = releaseIdleMs;
    const paint = () => {
      if (!row || phase !== PHASE.tracking) return;
      const offset = offsetFor(travel);
      const progress = Math.min(offset / ARM_PX, 1);
      row.box.style.transform = `translate3d(${-row.sign * offset}px, 0, 0)`;
      if (row.cue) {
        row.cue.style.opacity = String(progress);
        row.cue.style.scale = String(armed ? 1 : 0.5 + 0.4 * progress);
      }
    };
    const frame = oncePerFrame(paint);

    const snapBack = (moved: Row) => {
      frame.cancel();
      moved.message.removeAttribute("data-swipe-active");
      moved.message.removeAttribute("data-swipe-armed");
      moved.box.style.transform = "";
      if (moved.cue) {
        moved.cue.style.opacity = "";
        moved.cue.style.scale = "";
      }
    };

    const release = () => {
      const moved = phase === PHASE.tracking ? row : null;
      const replied = moved !== null && armed;
      row = null;
      deltas = [];
      travel = 0;
      cross = 0;
      armed = false;
      phase = replied ? "ignored" : "idle";
      quietMs = replied ? REPLY_COOLDOWN_MS : releaseIdleMs;
      quiet = replied ? after(REPLY_COOLDOWN_MS, release) : undefined;
      if (!moved) return;
      snapBack(moved);
      if (replied) replyToMessage(moved.hosted.id, moved.hosted.role);
    };

    const lift = () => {
      quiet?.();
      release();
    };

    const onWheel = (event: WheelEvent) => {
      if (event.shiftKey || event.ctrlKey) return;
      const scroller = scrollRef.current;
      if (!scroller || !(event.target instanceof Node) || !scroller.contains(event.target)) return;
      quiet?.();
      step(event, scroller);
      quiet?.();
      if (phase !== PHASE.idle)
        quiet = after(phase === PHASE.tracking ? quietMs : RELEASE_IDLE_MS, release);
    };

    const step = (event: WheelEvent, scroller: Element) => {
      if (event.deltaMode !== 0) {
        if (phase === PHASE.idle) phase = "ignored";
        return;
      }
      if (phase === PHASE.idle) {
        row = rowAt(event.target, scroller);
        phase = row ? "deciding" : "ignored";
      }
      if (phase === PHASE.ignored || !row) return;
      const delta = row.sign * event.deltaX;
      if (phase === PHASE.tracking) {
        deltas = [...deltas.slice(1 - MOMENTUM_SAMPLE_SIZE), delta];
        const lifted = (event.deltaX === 0 && event.deltaY === 0) || isMomentumTail(deltas);
        if (lifted && armed) return lift();
        travel = Math.max(0, travel + delta);
      } else {
        travel += delta;
        cross += Math.abs(event.deltaY);
        if (Math.abs(travel) + cross < AXIS_DECISION_PX) return;
        if (travel <= 2 * cross) {
          phase = "ignored";
          return;
        }
        phase = "tracking";
        row.message.setAttribute("data-swipe-active", "");
      }
      const nextArmed = armed ? travel >= DISARM_PX : travel >= ARM_PX;
      if (nextArmed !== armed) {
        armed = nextArmed;
        row.message.toggleAttribute("data-swipe-armed", armed);
        if (armed) hapticTickBridge()?.();
      }
      frame.request();
    };

    const offBegin = desktop?.onTrackpadScrollBegin(() => {
      if (phase !== PHASE.ignored || quietMs === REPLY_COOLDOWN_MS) return;
      quiet?.();
      phase = "idle";
      quietMs = releaseIdleMs;
    });
    const offEnd = desktop?.onTrackpadScrollEnd(() => {
      if (phase === PHASE.tracking) lift();
    });

    document.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      offBegin?.();
      offEnd?.();
      document.removeEventListener("wheel", onWheel);
      quiet?.();
      if (row) snapBack(row);
    };
  }, [scrollRef]);
}
