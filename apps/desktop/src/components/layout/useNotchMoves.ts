import { pollUntil } from "@/lib/dom/schedule";
import { useImperativeHandle, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { sleep } from "@arden-hq/std/sleep";
import { animate, type MotionValue } from "motion/react";
import { EASE_OUT, NOTCH } from "@/lib/motion/tokens";
import {
  ARRIVE_SHIFT,
  type Box,
  EASE,
  type Flight,
  GRACE_MS,
  GROWN,
  GROWN_PX,
  GROW_MAX_MS,
  LEAVE_SHIFT,
  SWAP_SCALE,
  unit
} from "@/components/layout/notchGeometry";
import type { NotchGeometry, NotchShapeHandle } from "@/components/layout/NotchShape";

export interface NotchMoveContext {
  readonly busy: RefObject<boolean>;
  readonly card: RefObject<HTMLDivElement | null>;
  readonly fill: RefObject<HTMLDivElement | null>;
  readonly flight: RefObject<Flight | undefined>;
  readonly goal: RefObject<{ width: number; height: number }>;
  readonly live: RefObject<{
    geometry: NotchGeometry;
    open: boolean;
    lead: string | undefined;
    centre: number;
  }>;
  readonly w: MotionValue<number>;
  readonly h: MotionValue<number>;
  readonly p: MotionValue<number>;
  readonly c: MotionValue<number>;
  readonly flyIn: MotionValue<number>;
  readonly flyOut: MotionValue<number>;
  readonly leadBox: (e: number, small: number) => Box;
  readonly paint: () => void;
  readonly reduced: boolean;
}

export function useNotchMoves(
  ref: Ref<NotchShapeHandle> | undefined,
  context: NotchMoveContext
): void {
  const {
    busy,
    card,
    fill,
    flight,
    goal,
    live,
    w,
    h,
    p,
    c,
    flyIn,
    flyOut,
    leadBox,
    paint,
    reduced
  } = context;
  useImperativeHandle(ref, () => {
    const boxOf = (home: HTMLElement): Box => {
      const rect = home.getBoundingClientRect();
      const origin = fill.current?.getBoundingClientRect();
      return {
        x: rect.left - (origin?.left ?? 0),
        y: rect.top - (origin?.top ?? 0),
        size: rect.width,
        radius: Math.min(
          Number.parseFloat(getComputedStyle(home).borderTopLeftRadius),
          rect.width / 2
        )
      };
    };
    const homeOf = (key: string): HTMLElement | null =>
      fill.current?.querySelector<HTMLElement>(`[data-notch-home="${CSS.escape(key)}"]`) ?? null;
    const grown = (): Promise<void> => {
      const start = { width: w.get(), height: h.get() };
      return pollUntil(
        () => {
          const to = goal.current;
          const span = Math.max(
            Math.abs(to.width - start.width),
            Math.abs(to.height - start.height)
          );
          const left = Math.max(Math.abs(to.width - w.get()), Math.abs(to.height - h.get()));
          return left <= Math.max(GROWN_PX, span * (1 - GROWN));
        },
        { firstMs: 34, everyMs: 16, limitMs: GROW_MAX_MS }
      );
    };
    const swap = (commit: () => void): boolean => {
      const cardBox = card.current;
      if (busy.current || cardBox === null) return false;
      busy.current = true;
      const out = play(cardBox, [{ opacity: 1 }, { opacity: 0 }], {
        seconds: NOTCH.swapOut,
        easing: "ease-out",
        fill: "forwards"
      });
      void ended(out, NOTCH.swapOut).then(async () => {
        flushSync(commit);
        if (!reduced) await grown();
        out.cancel();
        play(
          cardBox,
          reduced
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, transform: `scale(${SWAP_SCALE})` },
                { opacity: 1, transform: "scale(1)" }
              ],
          { seconds: NOTCH.swapIn, easing: EASE }
        );
        busy.current = false;
      });
      return true;
    };
    const move = (to: string | undefined, small: boolean, commit: () => void): boolean => {
      const cardBox = card.current;
      if (reduced) return swap(commit);
      if (busy.current || cardBox === null) return false;
      busy.current = true;
      const from = live.current.lead;
      const homeIn = to === undefined ? null : homeOf(to);
      const homeOut = from === undefined ? null : homeOf(from);
      const hidden: HTMLElement[] = [];
      const hide = (home: HTMLElement) => {
        home.style.visibility = "hidden";
        hidden.push(home);
      };
      const flying: Flight = {
        in:
          to === undefined || homeIn === null
            ? undefined
            : { key: to, from: boxOf(homeIn), small: small ? 1 : 0 },
        out:
          from === undefined
            ? undefined
            : {
                key: from,
                start: leadBox(unit(p.get()), unit(c.get())),
                to: homeOut === null ? undefined : boxOf(homeOut)
              }
      };
      flight.current = flying;
      flyIn.jump(0);
      flyOut.jump(0);
      if (homeOut !== null) hide(homeOut);
      if (homeIn !== null && cardBox.contains(homeIn)) hide(homeIn);
      paint();
      const flights: Promise<void>[] = [];
      if (flying.in !== undefined) flights.push(run(flyIn, NOTCH.flight));
      if (flying.out?.to !== undefined) flights.push(run(flyOut, NOTCH.flight));
      const back = to === undefined;
      const shift = back ? LEAVE_SHIFT : -LEAVE_SHIFT;
      const leave = play(
        cardBox,
        [
          { opacity: 1, translate: "0 0" },
          { opacity: 0, translate: `0 ${from === undefined ? 0 : shift}px` }
        ],
        { seconds: NOTCH.leave, easing: "ease-in", fill: "forwards" }
      );
      void ended(leave, NOTCH.leave).then(() => {
        flushSync(commit);
        leave.cancel();
        cardBox.style.opacity = "0";
        let landing: HTMLElement | null = null;
        if (flying.out !== undefined && flying.out.to === undefined) {
          landing = homeOf(flying.out.key);
          if (landing === null) flying.out = undefined;
          else {
            landing.scrollIntoView({ block: "nearest" });
            flying.out.to = boxOf(landing);
            hide(landing);
            flights.push(run(flyOut, NOTCH.land));
          }
        }
        const arrived = grown().then(() => {
          cardBox.style.opacity = "";
          const marked = [...cardBox.querySelectorAll<HTMLElement>("[data-notch-step]")];
          const steps = marked.length > 0 ? marked : [...cardBox.children];
          steps.forEach((step, index) => {
            if (landing !== null && step.contains(landing))
              play(step, [{ opacity: 0 }, { opacity: 1 }], {
                seconds: NOTCH.message,
                easing: "ease-out"
              });
            else
              play(
                step,
                [
                  { opacity: 0, translate: `0 ${back ? -ARRIVE_SHIFT : ARRIVE_SHIFT}px` },
                  { opacity: 1, translate: "0 0" }
                ],
                {
                  seconds: NOTCH.arrive,
                  wait: index * (back ? NOTCH.rowStep : NOTCH.step),
                  easing: EASE,
                  fill: "backwards"
                }
              );
          });
        });
        paint();
        void Promise.all([...flights, arrived]).then(() => {
          flight.current = undefined;
          for (const home of hidden) home.style.visibility = "";
          busy.current = false;
          paint();
        });
      });
      return true;
    };
    return { move, swap };
  });
}

function play(
  element: Element,
  frames: Keyframe[],
  {
    seconds,
    wait = 0,
    easing,
    fill = "none"
  }: {
    readonly seconds: number;
    readonly wait?: number;
    readonly easing: string;
    readonly fill?: FillMode;
  }
): Animation {
  return element.animate(frames, { duration: seconds * 1000, delay: wait * 1000, easing, fill });
}

const ended = (animation: Animation, seconds: number): Promise<void> =>
  Promise.race([
    animation.finished.then(
      () => undefined,
      () => undefined
    ),
    sleep(seconds * 1000 + GRACE_MS)
  ]);

const run = (value: MotionValue<number>, seconds: number): Promise<void> =>
  Promise.race([
    new Promise<void>((resolve) => {
      animate(value, 1, { duration: seconds, ease: EASE_OUT, onComplete: resolve });
    }),
    sleep(seconds * 1000 + GRACE_MS)
  ]);
