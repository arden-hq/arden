import { useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { animate, useMotionValue } from "motion/react";
import { useReduceMotion } from "@/hooks/useReduceMotion";
import { withCssVars } from "@/lib/dom/cssVars";
import { SPRING_NOTCH_CLOSE, SPRING_NOTCH_OPEN } from "@/lib/motion/tokens";
import { useLatest } from "@/lib/react/useLatest";
import "./notch-shape.css";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";
import {
  AT_ONCE,
  type Box,
  CHAT_WIDTH,
  CLOSED_CORNERS,
  type Flight,
  GAP,
  HALO,
  INSET,
  MARK,
  NOTCH_TILE,
  NUDGE,
  OPEN_CORNERS,
  OPEN_WIDTH,
  SMALL_TILE,
  TILE_CORNERS,
  WING,
  mix,
  mixBox,
  notchOutline,
  placeTile,
  smooth,
  unit
} from "@/components/layout/notchGeometry";
import { useNotchMoves } from "@/components/layout/useNotchMoves";
import { KEY } from "@/lib/dom/keys";

export interface NotchGeometry {
  readonly notchWidth: number;
  readonly notchHeight: number;
}

export interface NotchTile {
  readonly key: string;
  readonly face: ReactNode;
}

export interface NotchShapeHandle {
  readonly move: (to: string | undefined, chat: boolean, commit: () => void) => boolean;
  readonly swap: (commit: () => void) => boolean;
}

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
  readonly chat: boolean;
  readonly active: boolean;
  readonly nudge: boolean;
  readonly shake: string | undefined;
  readonly glow: string | undefined;
  readonly tiles: readonly NotchTile[];
  readonly lead: string | undefined;
  readonly press: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly trail: ReactNode;
  readonly tabs: ReactNode;
  readonly tint: string | undefined;
  readonly onPointerOver: (over: boolean) => void;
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

  const leadBox = (e: number, small: number): Box => {
    const { geometry: g, centre } = live.current;
    return {
      x: mix(centre - g.notchWidth / 2 - GAP - MARK, centre - w.get() / 2 + INSET, e),
      y: mix((g.notchHeight - MARK) / 2, g.notchHeight + GAP, e),
      size: mix(MARK, mix(NOTCH_TILE, SMALL_TILE, small), e),
      radius: mix(TILE_CORNERS.mark, mix(TILE_CORNERS.tile, TILE_CORNERS.small, small), e)
    };
  };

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

  useResizeObserver(
    () => (stage.current && card.current ? [stage.current, card.current] : []),
    () => {
      const stageBox = stage.current;
      const cardBox = card.current;
      if (stageBox === null || cardBox === null) return;
      setSize((last) => {
        const next = { centre: stageBox.clientWidth / 2, card: cardBox.offsetHeight };
        return next.centre === last.centre && next.card === last.card ? last : next;
      });
    },
    [],
    { beforePaint: true, immediate: true }
  );

  useSubscription(() => {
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
    if (flight.current === undefined) moves.push(animate(c, small, how));
    else c.jump(small);
    return () => {
      for (const move of moves) move.stop();
    };
  }, [geometry, open, chat, active, nudge, reduced, size.card, w, h, rt, rb, p, c]);

  useSubscription(() => {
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
    return () => stops.forEach((stop) => stop());
  }, [painter, w, h, rt, rb, p, c, flyIn, flyOut]);
  useAfterLayout(() => {
    painter.current();
  });

  useMirror(shake, (shaken) => {
    const body = shape.current;
    if (shaken === undefined || body === null) return;
    body.removeAttribute("data-shake");
    void body.offsetWidth;
    body.setAttribute("data-shake", "");
  });

  useMirror(glow, (glowing) => {
    const box = light.current;
    if (glowing === undefined || box === null) return;
    box.removeAttribute("data-glow");
    void box.offsetWidth;
    box.setAttribute("data-glow", "");
  });

  useNotchMoves(ref, {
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
            if (event.key === KEY.escape) onEscape();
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
