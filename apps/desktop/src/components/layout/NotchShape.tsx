import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref
} from "react";
import { flushSync } from "react-dom";
import { sleep } from "@arden-hq/std/sleep";
import { animate, useMotionValue, type MotionValue } from "motion/react";
import { useReduceMotion } from "@/hooks/useReduceMotion";
import { withCssVars } from "@/lib/dom/cssVars";
import {
  EASE_OUT,
  MOTION,
  NOTCH,
  SPRING_NOTCH_CLOSE,
  SPRING_NOTCH_OPEN,
  cubicBezierCss
} from "@/lib/motion/tokens";
import { useLatest } from "@/lib/react/useLatest";
import "./notch-shape.css";

/** The hardware notch the shape hangs around, in points. */
export interface NotchGeometry {
  readonly notchWidth: number;
  readonly notchHeight: number;
}

/** A place's mark, drawn at tile size. Every place whose mark may become the tile has one. */
export interface NotchTile {
  readonly key: string;
  readonly face: ReactNode;
}

export interface NotchShapeHandle {
  /**
   * From one place to another, or to and from the list. `to`'s small mark (its tab or its
   * row) grows into the tile while the tile shrinks back onto its own small mark; the
   * card's words leave, `commit` puts the new ones in, and they arrive one after another.
   * `chat` says the tile it grows into is the chat's small one. False when a move is
   * already under way: nothing was done.
   */
  readonly move: (to: string | undefined, chat: boolean, commit: () => void) => boolean;
  /** The card cross-fades around `commit`: the short card becomes the chat. */
  readonly swap: (commit: () => void) => boolean;
}

/** The open card's width, the whole chat's, and the wing on each side of the notch that holds a closed mark. */
const OPEN_WIDTH = 400;
const CHAT_WIDTH = 480;
const WING = 30;
/** The tile, the chat's small tile, and a closed mark. */
export const NOTCH_TILE = 76;
const SMALL_TILE = 40;
const MARK = 16;
/** The card's side inset, and the gap between the notch and a closed mark. */
const INSET = 16;
const GAP = 6;
/** While open, the pointer may miss the shape by this much and still be on it. */
const HALO = 36;
/** The outline's corners, boring.notch's own: concave top, convex bottom. */
const CLOSED_CORNERS = { top: 6, bottom: 14, idleBottom: 12 } as const;
const OPEN_CORNERS = { top: 19, bottom: 24 } as const;
/** How much the closed body grows when the pointer rests on it or work ends. */
const NUDGE = { wing: 4, height: 3, idleWidth: 6, idleHeight: 2 } as const;
const TILE_CORNERS = { mark: MARK / 2, tile: 16, small: 11 } as const;
/** How far the card's words travel as they leave and arrive. */
const LEAVE_SHIFT = 6;
const ARRIVE_SHIFT = 8;
const SWAP_SCALE = 0.96;
/**
 * A change of size is a sequence (Emil Kowalski's choreograph skill: two rich states in a
 * body that changes width and height). The words leave, the body grows or shrinks, and the
 * new words arrive once it has covered this much of the way, a little before it settles.
 */
const GROWN = 0.8;
const GROWN_PX = 6;
const GROW_MAX_MS = 450;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly radius: number;
}

/** A move under way: the tile flying in from its small mark, and the one flying back to its own. */
interface Flight {
  /** `small` says it lands as the chat's small tile; where it lands follows the body as it grows. */
  in: { readonly key: string; readonly from: Box; readonly small: number } | undefined;
  out: { readonly key: string; readonly start: Box; to: Box | undefined } | undefined;
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const mixBox = (a: Box, b: Box, t: number): Box => ({
  x: mix(a.x, b.x, t),
  y: mix(a.y, b.y, t),
  size: mix(a.size, b.size, t),
  radius: mix(a.radius, b.radius, t)
});
const unit = (value: number): number => Math.max(0, Math.min(1, value));
const smooth = (from: number, to: number, value: number): number => {
  const t = unit((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/**
 * The black body that hangs from the top edge of the notch window: a plain shape with no
 * outline. At rest it is the hardware notch itself, so it cannot be seen. With work going
 * on it has a wing on each side: the place's mark on the left of the camera, a signal on
 * the right. Open, it is a card.
 *
 * Shape and motion follow the approved demo (research/aside/notch-demo), which follows
 * boring.notch. One outline, concave top corners and convex bottom ones, clips everything.
 * Width, height and both radii move together on one spring (the open one when the body
 * grows, the close one when it shrinks); two more of the same kind drive "how open" and
 * "how much the chat" for what is inside. The mark beside the camera is the tile: one
 * element that grows and moves as the body opens, so it never blinks. The card scales up
 * from the notch, its title first and the rest a beat later, and leaves before the body is
 * small. While open, an unseen margin around the body still counts as on it.
 */
export function NotchShape({
  ref,
  geometry,
  open,
  chat,
  active,
  nudge,
  shake,
  glow,
  tiles,
  lead,
  press,
  trail,
  tabs,
  tint,
  onPointerOver,
  onPress,
  onEscape,
  children
}: {
  readonly ref?: Ref<NotchShapeHandle>;
  readonly geometry: NotchGeometry;
  readonly open: boolean;
  /** The open card is the whole chat: the tile is the small one. */
  readonly chat: boolean;
  /** Something works or waits: the closed body has its wings. */
  readonly active: boolean;
  /** The closed body grows a little: the pointer rests on it, or work just ended. */
  readonly nudge: boolean;
  /** Each new name shakes the body once: work that failed. */
  readonly shake: string | undefined;
  /** Each new name makes the body's edge glow green once: work that ended well. */
  readonly glow: string | undefined;
  readonly tiles: readonly NotchTile[];
  /** The tile that is the mark beside the camera and the open card's tile. */
  readonly lead: string | undefined;
  /** What a press on the open card's tile does, under its accessible name. */
  readonly press: { readonly label: string; readonly onPress: () => void } | undefined;
  /** The signal on the right of the camera. */
  readonly trail: ReactNode;
  /** The row at the open card's top left. */
  readonly tabs: ReactNode;
  /** The colour of the card's one coloured line and its bar. */
  readonly tint: string | undefined;
  readonly onPointerOver: (over: boolean) => void;
  /** A press on the closed body. */
  readonly onPress: () => void;
  readonly onEscape: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const reduced = useReduceMotion();
  const stage = useRef<HTMLDivElement>(null);
  const shape = useRef<HTMLDivElement>(null);
  const halo = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const light = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const tabsBox = useRef<HTMLDivElement>(null);
  const trailBox = useRef<HTMLSpanElement>(null);
  const pressBox = useRef<HTMLButtonElement>(null);
  const tileBoxes = useRef(new Map<string, HTMLElement>());
  const flight = useRef<Flight | undefined>(undefined);
  const busy = useRef(false);
  const [size, setSize] = useState({ centre: 0, card: 0 });
  /** The size the body is heading for. */
  const goal = useRef({ width: 0, height: 0 });

  const w = useMotionValue<number>(geometry.notchWidth);
  const h = useMotionValue<number>(geometry.notchHeight);
  const rt = useMotionValue<number>(CLOSED_CORNERS.top);
  const rb = useMotionValue<number>(CLOSED_CORNERS.idleBottom);
  const p = useMotionValue<number>(0);
  const c = useMotionValue<number>(0);
  const flyIn = useMotionValue<number>(0);
  const flyOut = useMotionValue<number>(0);

  const live = useLatest({ geometry, open, lead, centre: size.centre });

  /** Where the tile stands for a given "how open" and "how much the chat". Open, it keeps to the body's live left edge. */
  const leadBox = (e: number, small: number): Box => {
    const { geometry: g, centre } = live.current;
    return {
      x: mix(centre - g.notchWidth / 2 - GAP - MARK, centre - w.get() / 2 + INSET, e),
      y: mix((g.notchHeight - MARK) / 2, g.notchHeight + GAP, e),
      size: mix(MARK, mix(NOTCH_TILE, SMALL_TILE, small), e),
      radius: mix(TILE_CORNERS.mark, mix(TILE_CORNERS.tile, TILE_CORNERS.small, small), e)
    };
  };

  /** Writes every moving part from the springs. It reads no layout. */
  const paint = (): void => {
    const { geometry: g, open: isOpen, lead: leadKey, centre } = live.current;
    const fillBox = fill.current;
    const cardBox = card.current;
    if (fillBox === null || cardBox === null) return;
    const width = w.get();
    const height = h.get();
    const top = rt.get();
    fillBox.style.clipPath = notchOutline(centre, width, height, top, rb.get());
    const e = unit(p.get());
    const reach = e > 0.9;
    // Leaving, the words are gone before the body is small; arriving, the title leads.
    cardBox.style.setProperty(
      "--notch-o1",
      String(isOpen ? smooth(0.5, 0.85, e) : smooth(0.55, 0.95, e))
    );
    cardBox.style.setProperty(
      "--notch-o2",
      String(isOpen ? smooth(0.65, 1, e) : smooth(0.7, 1, e))
    );
    cardBox.style.transform = `scale(${0.84 + 0.16 * smooth(0, 1, e)})`;
    cardBox.style.pointerEvents = reach ? "auto" : "none";
    const wing = Math.max(0, (width - g.notchWidth) / 2);
    const shown = smooth(14, 26, wing);
    const at = leadBox(e, unit(c.get()));
    const flying = flight.current;
    for (const [key, tile] of tileBoxes.current) {
      if (flying?.out?.key === key) {
        const { start, to } = flying.out;
        placeTile(tile, to === undefined ? start : mixBox(start, to, flyOut.get()), 1);
      } else if (flying?.in?.key === key)
        placeTile(tile, mixBox(flying.in.from, leadBox(1, flying.in.small), flyIn.get()), 1);
      else placeTile(tile, at, key === leadKey && flying?.in === undefined ? shown : 0);
    }
    const pressing = pressBox.current;
    if (pressing !== null) {
      pressing.style.transform = `translate(${at.x}px, ${at.y}px)`;
      pressing.style.width = `${at.size}px`;
      pressing.style.height = `${at.size}px`;
      pressing.style.borderRadius = `${at.radius}px`;
      pressing.style.pointerEvents = reach && flying === undefined ? "auto" : "none";
    }
    const trailing = trailBox.current;
    if (trailing !== null) {
      const x = mix(centre + g.notchWidth / 2 + GAP, centre + width / 2 - INSET - MARK, e);
      trailing.style.transform = `translate(${x}px, ${(g.notchHeight - MARK) / 2}px)`;
      trailing.style.opacity = String(shown);
    }
    const tabsRow = tabsBox.current;
    if (tabsRow !== null) {
      tabsRow.style.transform = `translateX(${centre - width / 2 + INSET}px)`;
      tabsRow.style.opacity = String(smooth(0.6, 1, e));
      tabsRow.style.pointerEvents = reach ? "auto" : "none";
    }
    for (const box of [shadow.current, light.current]) {
      if (box === null) continue;
      box.style.transform = `translateX(${centre - width / 2}px)`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      box.style.borderRadius = `0 0 ${rb.get()}px ${rb.get()}px`;
    }
    if (shadow.current !== null) shadow.current.style.opacity = String(e);
    const margin = halo.current;
    if (margin !== null) {
      const pad = isOpen ? HALO : 0;
      const outer = width + 2 * top;
      margin.style.transform = `translateX(${centre - outer / 2 - pad}px)`;
      margin.style.width = `${outer + 2 * pad}px`;
      margin.style.height = `${height + pad}px`;
      margin.style.pointerEvents = isOpen ? "auto" : "none";
    }
  };
  const painter = useLatest(paint);

  useLayoutEffect(() => {
    const stageBox = stage.current;
    const cardBox = card.current;
    if (stageBox === null || cardBox === null) return undefined;
    const measure = () =>
      setSize((last) => {
        const next = { centre: stageBox.clientWidth / 2, card: cardBox.offsetHeight };
        return next.centre === last.centre && next.card === last.card ? last : next;
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stageBox);
    observer.observe(cardBox);
    return () => observer.disconnect();
  }, []);

  // Every value starts from where it stands, with the speed it has: a reversal never jumps.
  useEffect(() => {
    const { notchWidth, notchHeight } = geometry;
    const closed = active
      ? {
          width: notchWidth + 2 * (WING + (nudge ? NUDGE.wing : 0)),
          height: notchHeight + (nudge ? NUDGE.height : 0),
          bottom: CLOSED_CORNERS.bottom
        }
      : {
          width: notchWidth + (nudge ? NUDGE.idleWidth : 0),
          height: notchHeight + (nudge ? NUDGE.idleHeight : 0),
          bottom: CLOSED_CORNERS.idleBottom
        };
    const to = open
      ? {
          width: chat ? CHAT_WIDTH : OPEN_WIDTH,
          height: notchHeight + size.card,
          top: OPEN_CORNERS.top,
          bottom: OPEN_CORNERS.bottom
        }
      : { ...closed, top: CLOSED_CORNERS.top };
    goal.current = { width: to.width, height: to.height };
    const grows = to.height > h.get() + 0.5 || to.width > w.get() + 0.5;
    const spring = grows ? SPRING_NOTCH_OPEN : SPRING_NOTCH_CLOSE;
    const how = reduced ? AT_ONCE : spring;
    const small = open && chat ? 1 : 0;
    const moves = [
      animate(w, to.width, how),
      animate(h, to.height, how),
      animate(rt, to.top, how),
      animate(rb, to.bottom, how),
      animate(p, open ? 1 : 0, how)
    ];
    // A flying tile already heads for its final size: the spring would only arrive late.
    if (flight.current === undefined) moves.push(animate(c, small, how));
    else c.jump(small);
    return () => {
      for (const move of moves) move.stop();
    };
  }, [geometry, open, chat, active, nudge, reduced, size.card, w, h, rt, rb, p, c]);

  useEffect(() => {
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        painter.current();
      });
    };
    const stops = [w, h, rt, rb, p, c, flyIn, flyOut].map((value) => value.on("change", schedule));
    return () => {
      for (const stop of stops) stop();
    };
  }, [painter, w, h, rt, rb, p, c, flyIn, flyOut]);
  useLayoutEffect(() => {
    painter.current();
  });

  useEffect(() => {
    const body = shape.current;
    if (shake === undefined || body === null) return;
    body.removeAttribute("data-shake");
    void body.offsetWidth;
    body.setAttribute("data-shake", "");
  }, [shake]);

  useEffect(() => {
    const box = light.current;
    if (glow === undefined || box === null) return;
    box.removeAttribute("data-glow");
    void box.offsetWidth;
    box.setAttribute("data-glow", "");
  }, [glow]);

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
    /**
     * When the body has covered most of its way to the size `commit` gave it. It waits two
     * frames first, for the new card to be measured and the new size set. A window that is
     * not drawn still gets there, by the clock.
     */
    const grown = (): Promise<void> => {
      const start = { width: w.get(), height: h.get() };
      return Promise.race([
        new Promise<void>((resolve) => {
          const check = () => {
            const to = goal.current;
            const span = Math.max(
              Math.abs(to.width - start.width),
              Math.abs(to.height - start.height)
            );
            const left = Math.max(Math.abs(to.width - w.get()), Math.abs(to.height - h.get()));
            if (left <= Math.max(GROWN_PX, span * (1 - GROWN))) resolve();
            else setTimeout(check, 16);
          };
          setTimeout(check, 34);
        }),
        sleep(GROW_MAX_MS)
      ]);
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
      // Reduce motion: no flight, the card only cross-fades.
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
      // A small mark whose tile is in flight is not drawn twice.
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
        // The words stay hidden while the body changes size, but without the leave's shift:
        // the row the tile lands on is measured where it will stand.
        leave.cancel();
        cardBox.style.opacity = "0";
        let landing: HTMLElement | null = null;
        // Back to the list: the row the tile lands on exists only now. It is measured at
        // rest, before the other rows start to move, so the tile lands exactly on it.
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
        // The words stay gone while the body changes size; the tile flies along with it.
        const arrived = grown().then(() => {
          cardBox.style.opacity = "";
          const marked = [...cardBox.querySelectorAll<HTMLElement>("[data-notch-step]")];
          const steps = marked.length > 0 ? marked : [...cardBox.children];
          steps.forEach((step, index) => {
            // The row the tile lands on stays put.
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

  return (
    <div
      ref={stage}
      className="notch-stage"
      style={withCssVars({
        "--notch-height": `${geometry.notchHeight}px`,
        "--notch-open-width": `${chat ? CHAT_WIDTH : OPEN_WIDTH}px`,
        "--notch-tile": `${NOTCH_TILE}px`,
        "--notch-small-tile": `${SMALL_TILE}px`,
        "--notch-inset": `${INSET}px`,
        "--notch-tint": tint
      })}
    >
      <div
        ref={shape}
        className="notch-shape"
        data-open={open ? "" : undefined}
        onPointerEnter={() => onPointerOver(true)}
        onPointerLeave={() => onPointerOver(false)}
      >
        <div ref={halo} className="notch-shape__halo" />
        <div ref={shadow} className="notch-shape__shadow" />
        <div ref={light} className="notch-shape__glow" />
        <div
          ref={fill}
          className="notch-shape__fill"
          onPointerDown={() => {
            if (!open) onPress();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") onEscape();
          }}
        >
          <div ref={tabsBox} className="notch-tabs" inert={!open}>
            {tabs}
          </div>
          <div ref={card} className="notch-card" data-chat={chat ? "" : undefined} inert={!open}>
            {children}
          </div>
          <div className="notch-tiles" aria-hidden>
            {tiles.map((tile) => (
              <span
                key={tile.key}
                className="notch-tile"
                data-notch-tile={tile.key}
                data-lead={tile.key === lead ? "" : undefined}
                ref={(box) => {
                  if (box === null) return undefined;
                  tileBoxes.current.set(tile.key, box);
                  return () => {
                    tileBoxes.current.delete(tile.key);
                  };
                }}
              >
                {tile.face}
              </span>
            ))}
          </div>
          {press !== undefined && (
            <button
              ref={pressBox}
              type="button"
              className="notch-press"
              aria-label={press.label}
              tabIndex={open ? 0 : -1}
              onClick={press.onPress}
            />
          )}
          <span ref={trailBox} className="notch-trail">
            {trail}
          </span>
        </div>
      </div>
    </div>
  );
}

const AT_ONCE = { duration: MOTION.reduced } as const;
const EASE = cubicBezierCss(EASE_OUT);
const GRACE_MS = 80;

/** A tile is laid out at tile size and scaled, so its mark is drawn once and never resized. */
function placeTile(tile: HTMLElement, box: Box, opacity: number): void {
  const scale = box.size / NOTCH_TILE;
  tile.style.transform = `translate(${box.x}px, ${box.y}px) scale(${scale})`;
  tile.style.borderRadius = `${box.radius / scale}px`;
  tile.style.opacity = String(opacity);
}

/**
 * The body's outline as one path around `centre`. From the screen's edge it curves in to
 * the body's side (the concave top corner), runs down, rounds the bottom corners, and
 * mirrors back up.
 */
function notchOutline(
  centre: number,
  width: number,
  height: number,
  top: number,
  bottom: number
): string {
  const left = centre - width / 2;
  const right = centre + width / 2;
  const t = Math.min(top, height / 2);
  const b = Math.min(bottom, height - t, width / 2);
  return `path("M ${left - t} 0 Q ${left} 0 ${left} ${t} L ${left} ${height - b} Q ${left} ${height} ${left + b} ${height} L ${right - b} ${height} Q ${right} ${height} ${right} ${height - b} L ${right} ${t} Q ${right} 0 ${right + t} 0 Z")`;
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

/** When an animation has ended. A window that is not drawn still gets there, by the clock. */
const ended = (animation: Animation, seconds: number): Promise<void> =>
  Promise.race([
    animation.finished.then(
      () => undefined,
      () => undefined
    ),
    sleep(seconds * 1000 + GRACE_MS)
  ]);

/** Runs a flight from 0 to 1. */
const run = (value: MotionValue<number>, seconds: number): Promise<void> =>
  Promise.race([
    new Promise<void>((resolve) => {
      animate(value, 1, { duration: seconds, ease: EASE_OUT, onComplete: resolve });
    }),
    sleep(seconds * 1000 + GRACE_MS)
  ]);
