import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useReducedMotionConfig } from "motion/react";
import { WorkspaceRail } from "@/components/workspace/WorkspaceRail";
import {
  OverlayLayerScope,
  overlayMark,
  useDismissOnOutsidePress,
  useOverlayLayer,
  useOverlayOpenedSince
} from "@/lib/dom/overlayStack";
import { cubicBezierCss, EASE_SNAP, HOLD, MOTION } from "@/lib/motion/tokens";
import { stepFlyoutHold, type FlyoutHold } from "@/lib/shell/flyoutHold";
import { clampSidebarDockY, snapSidebarDock } from "@/lib/shell/shellOwnership";
import type { SidebarDock } from "@/stores/types";
import { StatusMark } from "@/components/ui/StatusMark";

export interface SidebarCardItem {
  readonly key: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly current: boolean;
  readonly badge?: string | undefined;
  readonly dot?: "warn" | "ink" | undefined;
  readonly onChoose: () => void;
  readonly onIntent?: (() => void) | undefined;
  readonly tour?: string | undefined;
  readonly flyout?: string | undefined;
}

const DRAG_THRESHOLD_PX = 4;
const FLYOUT_EDGE_PX = 8;
const ms = (seconds: number) => Math.round(seconds * 1000);

export function SidebarCard({
  collapsed,
  settled,
  dock,
  groups,
  foot,
  renderFlyout,
  closeKey,
  keepKey,
  landed,
  onDock
}: {
  readonly collapsed: boolean;
  readonly settled: boolean;
  readonly dock: SidebarDock;
  readonly groups: ReadonlyArray<ReadonlyArray<SidebarCardItem>>;
  readonly foot: ReactNode;
  readonly renderFlyout: (key: string) => ReactNode;
  readonly closeKey: string;
  readonly keepKey: string;
  readonly landed: boolean;
  readonly onDock: (dock: SidebarDock) => void;
}) {
  const flyoutId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const flyRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const [fly, setFly] = useState<{
    readonly key: string;
    readonly open: boolean;
    readonly swap: boolean;
    readonly mark: number;
  } | null>(null);
  const openKey = fly?.open ? fly.key : null;
  const timers = useRef({ open: 0, close: 0, aim: 0 });
  const hovered = useRef<string | null>(null);
  const pointerX = useRef({ last: 0, dx: 0 });
  const closeDeferred = useRef(false);
  const chosenAt = useRef(0);
  const menuUp = useOverlayOpenedSince(fly?.open ? fly.mark : undefined);
  const overlayUp = useRef(menuUp);
  useEffect(() => {
    overlayUp.current = menuUp;
  }, [menuUp]);

  const clearTimers = useCallback(() => {
    window.clearTimeout(timers.current.open);
    window.clearTimeout(timers.current.close);
    window.clearTimeout(timers.current.aim);
  }, []);
  const flyTo = useCallback((key: string) => {
    const mark = overlayMark();
    setFly((was) =>
      was?.open
        ? { key, open: true, swap: was.key !== key, mark: was.mark }
        : { key, open: true, swap: false, mark }
    );
  }, []);
  const close = useCallback(() => {
    clearTimers();
    closeDeferred.current = false;
    setFly((was) => (was?.open ? { ...was, open: false, swap: false } : was));
  }, [clearTimers]);
  const scheduleClose = useCallback(() => {
    window.clearTimeout(timers.current.close);
    timers.current.close = window.setTimeout(() => {
      if (overlayUp.current) closeDeferred.current = true;
      else close();
    }, ms(HOLD.grace));
  }, [close]);

  useEffect(() => {
    if (!menuUp && closeDeferred.current) {
      closeDeferred.current = false;
      scheduleClose();
    }
  }, [menuUp, scheduleClose]);

  const flyable = collapsed && settled;
  if (!flyable && fly !== null) setFly(null);
  useEffect(() => {
    if (!flyable) clearTimers();
  }, [clearTimers, flyable]);
  useEffect(() => clearTimers, [clearTimers]);

  const hold = useRef<FlyoutHold>({ route: { closeKey, keepKey, landed }, landing: false });
  useEffect(() => {
    const step = stepFlyoutHold(hold.current, { closeKey, keepKey, landed });
    hold.current = step.hold;
    if (!step.close) return;
    if (performance.now() - chosenAt.current < ms(HOLD.grace)) return;
    close();
  }, [close, closeKey, keepKey, landed]);

  const flyLayer = useOverlayLayer(flyRef, openKey !== null, close, {
    blocksInput: false,
    passive: true
  });
  useDismissOnOutsidePress(
    flyRef,
    openKey !== null,
    close,
    (target) => overlayUp.current || cardRef.current?.contains(target) === true
  );

  useEffect(() => {
    if (!openKey) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
      cardRef.current?.querySelector<HTMLElement>(`[data-fly="${CSS.escape(openKey)}"]`)?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, openKey]);

  useEffect(() => {
    if (!openKey) return;
    window.addEventListener("blur", scheduleClose);
    return () => window.removeEventListener("blur", scheduleClose);
  }, [openKey, scheduleClose]);

  const flyOpen = useRef(false);
  useEffect(() => {
    flyOpen.current = fly?.open === true;
  }, [fly]);
  useEffect(() => {
    const flyout = flyRef.current;
    if (!flyout) return;
    const onEnter = () => {
      window.clearTimeout(timers.current.close);
      window.clearTimeout(timers.current.aim);
      closeDeferred.current = false;
    };
    const onLeave = () => {
      if (flyOpen.current) scheduleClose();
    };
    flyout.addEventListener("pointerenter", onEnter);
    flyout.addEventListener("pointerleave", onLeave);
    return () => {
      flyout.removeEventListener("pointerenter", onEnter);
      flyout.removeEventListener("pointerleave", onLeave);
    };
  }, [scheduleClose]);

  const towardFlyout = () =>
    dock.side === "left" ? pointerX.current.dx > 1 : pointerX.current.dx < -1;
  const enter = (key: string) => {
    hovered.current = key;
    clearTimers();
    closeDeferred.current = false;
    if (openKey === key) return;
    if (openKey === null) timers.current.open = window.setTimeout(() => flyTo(key), ms(HOLD.beat));
    else if (towardFlyout()) {
      timers.current.aim = window.setTimeout(() => {
        if (hovered.current === key) flyTo(key);
      }, ms(HOLD.aim));
    } else flyTo(key);
  };
  const leave = () => {
    hovered.current = null;
    window.clearTimeout(timers.current.open);
    window.clearTimeout(timers.current.aim);
    if (fly?.open) scheduleClose();
  };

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

  const choose = (item: SidebarCardItem, keyboard: boolean, at: number) => {
    chosenAt.current = at;
    item.onChoose();
    if (!settled) return;
    clearTimers();
    flyTo(item.flyout ?? item.key);
    if (keyboard) {
      requestAnimationFrame(() => {
        const fly = flyRef.current;
        (
          fly?.querySelector<HTMLElement>(".list-row:is(button, a[href], [tabindex='0'])") ??
          fly?.querySelector<HTMLElement>("button:not([disabled]), a[href], [tabindex='0']")
        )?.focus();
      });
    }
  };

  return (
    <>
      <nav
        ref={cardRef}
        className="sidebar-card"
        aria-label="Sidebar"
        data-open={collapsed ? "true" : "false"}
        data-side={dock.side}
        data-dragging={dragging ? "true" : undefined}
        inert={!collapsed}
        style={{ top }}
        onPointerOver={(event) => {
          if (drag.current?.moved || !settled || !(event.target instanceof Element)) return;
          const key = event.target.closest<HTMLElement>("[data-fly]")?.dataset.fly;
          if (key) enter(key);
          else leave();
        }}
        onPointerLeave={leave}
        onPointerMove={(event) => {
          pointerX.current = { dx: event.clientX - pointerX.current.last, last: event.clientX };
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
            close();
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
        {groups.map((group, index) => (
          <Fragment key={group[0]?.key ?? "empty"}>
            {index > 0 && <span className="sidebar-card__sep" aria-hidden />}
            {group.map((item) => (
              <button
                key={item.key}
                type="button"
                className="sidebar-card__button"
                data-fly={item.flyout ?? item.key}
                data-tour={item.tour}
                data-flying={openKey === (item.flyout ?? item.key) ? "true" : undefined}
                aria-label={item.label}
                aria-expanded={openKey === (item.flyout ?? item.key)}
                aria-controls={flyoutId}
                aria-current={item.current ? "page" : undefined}
                onFocus={item.onIntent}
                onPointerEnter={item.onIntent}
                onClick={(event) => choose(item, event.detail === 0, event.timeStamp)}
              >
                {item.icon}
                {item.dot && (
                  <StatusMark
                    kind="dot"
                    tone={item.dot}
                    ringed
                    className="absolute top-[0.1875rem] right-[0.1875rem]"
                  />
                )}
                {item.badge !== undefined && (
                  <span className="sidebar-card__count" aria-hidden>
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </Fragment>
        ))}
        <span className="sidebar-card__sep" aria-hidden />
        {foot}
      </nav>
      <div
        ref={flyRef}
        id={flyoutId}
        className="sidebar-flyout"
        data-open={openKey ? "true" : "false"}
        data-side={dock.side}
        inert={!openKey}
        style={{ top, maxHeight: `calc(100vh - ${top + FLYOUT_EDGE_PX}px)` }}
      >
        {fly && collapsed && settled && (
          <WorkspaceRail label="Sidebar panel" presentation="flyout">
            <div
              key={fly.key}
              className="sidebar-flyout__in"
              data-swap={fly.swap ? "true" : undefined}
            >
              <OverlayLayerScope layer={flyLayer}>{renderFlyout(fly.key)}</OverlayLayerScope>
            </div>
          </WorkspaceRail>
        )}
      </div>
    </>
  );
}
