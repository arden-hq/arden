import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import { cubicBezierCss, EASE_SNAP, MOTION } from "@/lib/motion/tokens";
import { clampSidebarDockY, snapSidebarDock } from "@/lib/shell/shellOwnership";
import type { SidebarDock } from "@/stores/types";

const DRAG_THRESHOLD_PX = 4;
const ms = (seconds: number) => Math.round(seconds * 1000);

/** The collapsed sidebar's card: it holds what it is given, sits where it is
    docked, and can be dragged to either edge. */
export function SidebarCard({
  collapsed,
  dock,
  children,
  foot,
  onDock
}: {
  readonly collapsed: boolean;
  readonly dock: SidebarDock;
  readonly children: ReactNode;
  readonly foot: ReactNode;
  readonly onDock: (dock: SidebarDock) => void;
}) {
  const cardRef = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotionConfig() ?? false;

  const drag = useRef<{
    readonly x0: number;
    readonly y0: number;
    readonly id: number;
    moved: boolean;
  } | null>(null);
  const flip = useRef<DOMRect | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const endDrag = () => {
    const card = cardRef.current;
    const was = drag.current;
    drag.current = null;
    if (!card || !was?.moved) return;
    const dropped = card.getBoundingClientRect();
    card.style.transform = "";
    suppressClick.current = true;
    flip.current = dropped;
    const next = snapSidebarDock(dropped, { width: window.innerWidth, height: window.innerHeight });
    if (next.side === dock.side && next.y === dock.y) settleFrom();
    else onDock(next);
  };
  const settleFrom = () => {
    const card = cardRef.current;
    const from = flip.current;
    flip.current = null;
    if (card && from && !reducedMotion) {
      const to = card.getBoundingClientRect();
      card.animate(
        [
          { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` },
          { transform: "none" }
        ],
        { duration: ms(MOTION.sheet), easing: cubicBezierCss(EASE_SNAP) }
      );
    }
    requestAnimationFrame(() => setDragging(false));
  };
  useLayoutEffect(() => {
    if (flip.current) settleFrom();
  });

  const [view, setView] = useState(() => ({ height: window.innerHeight }));
  const [cardHeight, setCardHeight] = useState(0);
  useEffect(() => {
    const onResize = () => setView({ height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const measure = () => setCardHeight(card.offsetHeight);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);
  const top = clampSidebarDockY(dock.y, cardHeight, view.height);

  return (
    <nav
      ref={cardRef}
      className="sidebar-card"
      aria-label="Sidebar"
      data-tour="spaces"
      data-open={collapsed ? "true" : "false"}
      data-side={dock.side}
      data-dragging={dragging ? "true" : undefined}
      inert={!collapsed}
      style={{ top }}
      onPointerMove={(event) => {
        const pressed = drag.current;
        const card = cardRef.current;
        if (!pressed || !card) return;
        const dx = event.clientX - pressed.x0;
        const dy = event.clientY - pressed.y0;
        if (!pressed.moved) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          pressed.moved = true;
          setDragging(true);
          card.setPointerCapture(pressed.id);
        }
        card.style.transform = `translate(${dx}px, ${dy}px)`;
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        for (const animation of cardRef.current?.getAnimations() ?? []) animation.cancel();
        drag.current = {
          x0: event.clientX,
          y0: event.clientY,
          id: event.pointerId,
          moved: false
        };
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClickCapture={(event) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
      <span className="sidebar-card__sep" aria-hidden />
      {foot}
    </nav>
  );
}
