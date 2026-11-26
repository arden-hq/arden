import { flipsToOpposite } from "@/components/ui/flipSide";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject
} from "react";
import { SurfaceLevelProvider } from "@/components/workspace/SurfaceLevel";
import { useSurfaceLevel, liftedLevel } from "@/components/workspace/useSurfaceLevel";
import { createPortal } from "react-dom";
import { AnimatePresence, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { PopoverPanel } from "@/components/ui/PopoverPanel";
import {
  EXIT_FAST,
  MOTION,
  POPOVER_ENTER_TRANSITION,
  POSE_PORTALED_POPOVER_IN,
  POSE_PORTALED_POPOVER_OUT,
  POSE_PORTALED_POPOVER_VISIBLE
} from "@/lib/motion/tokens";
import {
  OverlayLayerScope,
  useDismissOnOutsidePress,
  useHasBlockingOverlay,
  useOverlayLayer
} from "@/lib/dom/overlayStack";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useScrollFade } from "@/components/ui/scrollFade";
import { useReanchor, ANCHOR_VIEWPORT_CHANGE_KIND } from "@/hooks/useReanchor";
import "@/components/layout/layout.css";
import "@/components/ui/anchored-popover.css";
import {
  ANCHORED_POPOVER_EDGE,
  ANCHORED_POPOVER_GAP,
  clamp,
  placeAnchoredPopover,
  type PopoverPosition,
  type Viewport
} from "@/components/ui/popoverPlacement";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";
import "@/components/layout/menu-list.css";

const CONTEXT_MENU_EDGE = 8;

const MENU_ITEM_SELECTOR =
  ':is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):not([disabled]):not([aria-disabled="true"])';

type Anchor = { x: number; y: number } | DOMRect | RefObject<HTMLElement | null>;

interface AnchoredPopoverBaseProps extends Pick<
  HTMLAttributes<HTMLDivElement>,
  "onMouseEnter" | "onMouseLeave"
> {
  open: boolean;
  onClose: () => void;
  anchor: Anchor;
  className?: string;
  size?: "sm" | "md" | "lg" | "content";
  menuSize?: keyof typeof MENU_SIZE_CLASS;
  align?: "start" | "end";
  side?: AnchoredPopoverPropsSide;
  gap?: number;
  cap?: string;
  matchAnchorWidth?: boolean;
  ariaLabel?: string;
  id?: string;
  role?: AnchoredPopoverPropsRole | undefined;
  dialog?: boolean;
  holdsForm?: boolean | undefined;
  closeOnScroll?: boolean;
  focusOnOpen?: boolean;
  instant?: boolean;
  leaveInstantly?: boolean;
  passive?: boolean;
  restoreFocusTarget?: HTMLElement | null;
  dismissGroup?: string;
  children: ReactNode;
}

const ANCHORED_POPOVER_PROPS_SIDE = { block: "block", inline: "inline" } as const;
type AnchoredPopoverPropsSide =
  (typeof ANCHORED_POPOVER_PROPS_SIDE)[keyof typeof ANCHORED_POPOVER_PROPS_SIDE];

const ANCHORED_POPOVER_PROPS_ROLE = { dialog: "dialog", tooltip: "tooltip" } as const;
type AnchoredPopoverPropsRole =
  (typeof ANCHORED_POPOVER_PROPS_ROLE)[keyof typeof ANCHORED_POPOVER_PROPS_ROLE];

const MENU_SIZE_CLASS = {
  min: "anchored-popover-menu-min",
  narrow: "mw-tab-menu",
  wide: "menu-wide",
  broad: "w-80 max-w-[calc(100vw-2rem)] !bg-[var(--floating)] !shadow-[var(--shadow-3)]"
} as const;

const POPOVER_VARIANT = { popover: "popover", menu: "menu", contextMenu: "context-menu" } as const;
type PopoverVariant = (typeof POPOVER_VARIANT)[keyof typeof POPOVER_VARIANT];

type AnchoredPopoverProps = AnchoredPopoverBaseProps &
  (
    | {
        variant?: typeof POPOVER_VARIANT.popover;
        padding?: "default" | "tight";
        title?: string;
      }
    | {
        variant: Exclude<PopoverVariant, typeof POPOVER_VARIANT.popover>;
        padding?: never;
        title?: never;
      }
  );

function isRefAnchor(anchor: Anchor): anchor is RefObject<HTMLElement | null> {
  return "current" in anchor;
}

function resolveRect(anchor: Anchor): {
  point: { x: number; y: number } | null;
  rect: DOMRect | null;
} {
  if (anchor instanceof DOMRect) return { point: null, rect: anchor };
  if (isRefAnchor(anchor)) {
    const el = anchor.current;
    return { point: null, rect: el ? el.getBoundingClientRect() : null };
  }
  return { point: { x: anchor.x, y: anchor.y }, rect: null };
}

function placeSidePopover(
  rect: Pick<DOMRect, "left" | "right" | "top">,
  width: number,
  height: number,
  viewport: Viewport,
  gap: number = ANCHORED_POPOVER_GAP
): PopoverPosition {
  const roomRight = viewport.width - rect.right - gap - ANCHORED_POPOVER_EDGE;
  const roomLeft = rect.left - gap - ANCHORED_POPOVER_EDGE;
  const flip = flipsToOpposite(width, roomRight, roomLeft);
  const left = clamp(
    flip ? rect.left - width - gap : rect.right + gap,
    ANCHORED_POPOVER_EDGE,
    Math.max(ANCHORED_POPOVER_EDGE, viewport.width - width - ANCHORED_POPOVER_EDGE)
  );
  const top = clamp(
    rect.top,
    ANCHORED_POPOVER_EDGE,
    Math.max(ANCHORED_POPOVER_EDGE, viewport.height - height - ANCHORED_POPOVER_EDGE)
  );
  const originY = clamp(rect.top - top, 0, height);

  return { left, top, transformOrigin: `${flip ? "100%" : "0"} ${originY}px` };
}

function placePointPopover(
  point: { x: number; y: number },
  width: number,
  height: number,
  viewport: Viewport
): PopoverPosition {
  const left = clamp(
    point.x,
    ANCHORED_POPOVER_EDGE,
    Math.max(ANCHORED_POPOVER_EDGE, viewport.width - width - ANCHORED_POPOVER_EDGE)
  );
  const top = clamp(
    point.y,
    ANCHORED_POPOVER_EDGE,
    Math.max(ANCHORED_POPOVER_EDGE, viewport.height - height - ANCHORED_POPOVER_EDGE)
  );
  const originX = left < point.x ? "right" : "left";
  const originY = top < point.y ? "bottom" : "top";

  return { left, top, transformOrigin: `${originY} ${originX}` };
}

function placeContextMenu(
  point: { x: number; y: number },
  width: number,
  height: number,
  viewport: Viewport
): PopoverPosition {
  return {
    left: clamp(
      point.x,
      CONTEXT_MENU_EDGE,
      Math.max(CONTEXT_MENU_EDGE, viewport.width - width - CONTEXT_MENU_EDGE)
    ),
    top: clamp(
      point.y,
      CONTEXT_MENU_EDGE,
      Math.max(CONTEXT_MENU_EDGE, viewport.height - height - CONTEXT_MENU_EDGE)
    ),
    transformOrigin: "top left"
  };
}

export function AnchoredPopover({
  open,
  onClose,
  anchor,
  className,
  size,
  menuSize,
  padding = "default",
  title,
  align = "start",
  side = "block",
  gap = ANCHORED_POPOVER_GAP,
  cap,
  matchAnchorWidth = false,
  variant = POPOVER_VARIANT.popover,
  ariaLabel,
  id,
  role: roleProp,
  dialog = false,
  holdsForm = false,
  closeOnScroll = false,
  focusOnOpen,
  instant = false,
  leaveInstantly = false,
  passive = false,
  restoreFocusTarget,
  dismissGroup,
  onMouseEnter,
  onMouseLeave,
  children
}: AnchoredPopoverProps): React.ReactPortal | null {
  const role = dialog ? ANCHORED_POPOVER_PROPS_ROLE.dialog : roleProp;
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const restoreFocusOnClose = useRef(true);
  const openedAbove = useRef<boolean | undefined>(undefined);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    transformOrigin: string;
    ready: boolean;
    width?: number;
    maxHeight?: number;
  }>({ left: 0, top: 0, transformOrigin: "top left", ready: false });
  const isContextMenu = variant === POPOVER_VARIANT.contextMenu;
  const openInstantly = instant || isContextMenu;
  const isMenu = variant === POPOVER_VARIANT.menu || isContextMenu;
  const dismiss = useCallback(
    (restoreFocus = true) => {
      if (isContextMenu) restoreFocusOnClose.current = restoreFocus;
      onClose();
    },
    [isContextMenu, onClose]
  );

  const overlayLayer = useOverlayLayer(ref, open, () => dismiss(true), {
    blocksInput: false,
    passive
  });
  useFocusTrap(
    ref,
    !isContextMenu && !passive && open && role !== ANCHORED_POPOVER_PROPS_ROLE.tooltip
  );
  const nested =
    useHasBlockingOverlay() ||
    (isRefAnchor(anchor) && Boolean(anchor.current?.closest("[data-overlay-layer]")));
  const surfaceLevel = liftedLevel(useSurfaceLevel());
  const reducedMotion = useReducedMotionConfig() ?? false;

  const pointKey =
    !(anchor instanceof DOMRect) && !isRefAnchor(anchor) ? `${anchor.x},${anchor.y}` : null;
  const ownCap = cap ?? (isContextMenu ? "calc(100vh - 1rem)" : undefined);
  const roomCap = pos.maxHeight === undefined ? undefined : `${pos.maxHeight}px`;
  const maxHeight =
    ownCap !== undefined && roomCap !== undefined
      ? `min(${ownCap}, ${roomCap})`
      : (ownCap ?? roomCap);
  const capped = maxHeight !== undefined;
  useScrollFade(body, open && capped, [pointKey, capped].join(":"));

  useAfterLayout(() => {
    if (!isContextMenu || !open) return;
    restoreRef.current = restoreFocusTarget ?? (document.activeElement as HTMLElement | null);
    restoreFocusOnClose.current = true;
  }, [isContextMenu, open, pointKey, restoreFocusTarget]);

  useFocusWhen(isContextMenu && open, () => () => {
    if (!restoreFocusOnClose.current) return;
    const el = restoreRef.current;
    if (el && document.contains(el)) el.focus();
  });

  if (!open && pos.ready) setPos({ ...pos, ready: false });
  const place = useCallback(() => {
    if (!open) {
      openedAbove.current = undefined;
      return;
    }
    const el = ref.current;
    if (!el) return;
    const { point, rect } = resolveRect(anchor);
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const placeAtPoint = isContextMenu ? placeContextMenu : placePointPopover;
    const placeAtRect = () => {
      if (!rect) return null;
      if (side === ANCHORED_POPOVER_PROPS_SIDE.inline)
        return placeSidePopover(rect, el.offsetWidth, el.offsetHeight, viewport, gap);
      const width = matchAnchorWidth ? rect.width : el.offsetWidth;
      const scrolled = body.current ? body.current.scrollHeight - body.current.clientHeight : 0;
      const placed = placeAnchoredPopover(
        rect,
        width,
        openedAbove.current === undefined ? el.offsetHeight : el.offsetHeight + scrolled,
        viewport,
        {
          align,
          gap,
          matchAnchorWidth,
          keepAbove: openedAbove.current
        }
      );
      openedAbove.current = placed.above;
      return matchAnchorWidth ? { ...placed, width } : placed;
    };
    const next = point
      ? placeAtPoint(point, el.offsetWidth, el.offsetHeight, viewport)
      : placeAtRect();
    if (!next) return;
    setPos((current) =>
      current.ready &&
      current.left === next.left &&
      current.top === next.top &&
      current.transformOrigin === next.transformOrigin &&
      current.width === ("width" in next ? next.width : undefined) &&
      current.maxHeight === next.maxHeight
        ? current
        : { ...next, ready: true }
    );
  }, [align, anchor, gap, isContextMenu, matchAnchorWidth, open, side]);
  useAfterLayout(place, [place]);
  useReanchor({
    active: open,
    onReposition: place,
    observe: () => [ref.current],
    anchor: () => (isRefAnchor(anchor) ? anchor.current : null),
    onViewportChange: (change) => {
      const liveAnchor = isRefAnchor(anchor) ? anchor.current : null;
      if (change.kind === ANCHOR_VIEWPORT_CHANGE_KIND.resize) {
        if (liveAnchor && !isContextMenu) return "reposition";
        dismiss(false);
        return "ignore";
      }
      const target = change.target;
      if (target instanceof Node && ref.current?.contains(target)) return "ignore";
      if (
        dismissGroup &&
        target instanceof Element &&
        target.closest("[data-popover-group]")?.getAttribute("data-popover-group") === dismissGroup
      )
        return "ignore";
      if (liveAnchor && target instanceof Node && !target.contains(liveAnchor)) return "ignore";
      if (liveAnchor && !closeOnScroll && !isContextMenu) return "reposition";
      dismiss(false);
      return "ignore";
    }
  });

  useFocusWhen(
    isMenu && !passive && (focusOnOpen ?? !isContextMenu) && open && pos.ready,
    () => ref.current?.querySelector<HTMLElement>(MENU_ITEM_SELECTOR)?.focus(),
    { restartOn: [focusOnOpen, isContextMenu, passive, pointKey] }
  );

  useDismissOnOutsidePress(
    ref,
    open,
    () => dismiss(!isContextMenu),
    (target) => {
      if (isRefAnchor(anchor) && anchor.current?.contains(target)) return true;
      return (
        dismissGroup !== undefined &&
        target instanceof Element &&
        target.closest("[data-popover-group]")?.getAttribute("data-popover-group") === dismissGroup
      );
    }
  );

  useEventListener(window, "blur", () => dismiss(false), { enabled: isContextMenu && open });

  const moveMenuFocus = useCallback((key: string) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []);
    if (items.length === 0) return false;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next = menuFocusIndex(key, idx, items.length);
    items[next]?.focus();
    return true;
  }, []);

  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.defaultPrevented || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
        return;
      if (
        (event.key === KEY.home || event.key === KEY.end) &&
        event.target instanceof Element &&
        event.target.closest("input, textarea, [contenteditable]")
      )
        return;
      if (moveMenuFocus(event.key)) event.preventDefault();
    },
    { enabled: isContextMenu && open }
  );

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isMenu) return;
    if (e.key === KEY.escape) {
      e.preventDefault();
      dismiss(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    if (!(e.target instanceof Element) || !e.target.closest(MENU_ITEM_SELECTOR)) return;
    if (moveMenuFocus(e.key)) e.preventDefault();
  };

  const root = document.querySelector("#app");
  if (!root) return null;

  const hiddenPose = reducedMotion ? { opacity: 0 } : POSE_PORTALED_POPOVER_IN;
  const visiblePose = reducedMotion ? { opacity: 1 } : POSE_PORTALED_POPOVER_VISIBLE;
  const fadedExit = reducedMotion
    ? { opacity: 0, transition: { duration: MOTION.reduced } }
    : { ...POSE_PORTALED_POPOVER_OUT, transition: EXIT_FAST };
  const exitVariants = {
    exit: (instant: boolean) => (instant ? { opacity: 0, transition: { duration: 0 } } : fadedExit)
  };

  return createPortal(
    <OverlayLayerScope layer={overlayLayer}>
      <AnimatePresence custom={leaveInstantly}>
        {open && (
          <PopoverPanel
            key={pointKey ?? undefined}
            ref={ref}
            id={id}
            initial={hiddenPose}
            animate={pos.ready ? visiblePose : hiddenPose}
            variants={exitVariants}
            custom={leaveInstantly}
            exit="exit"
            transition={popoverTransition({ reducedMotion: Boolean(reducedMotion), openInstantly })}
            className={clsx(
              "surface-panel surface-popover fixed",
              isContextMenu && "arden-context-menu",
              capped && "scroll-frame",
              menuSize !== undefined && MENU_SIZE_CLASS[menuSize],
              className
            )}
            data-popover-size={size}
            data-popover-inset={isMenu ? "menu" : padding}
            data-overlay-depth={nested ? "nested" : "page"}
            data-surface-level={surfaceLevel}
            style={{
              left: pos.left,
              top: pos.top,
              width: pos.width,
              maxHeight,
              zIndex: "var(--z-nested)",
              transformOrigin: pos.transformOrigin
            }}
            onContextMenu={isMenu ? (e) => e.preventDefault() : undefined}
            role={isMenu ? (role ?? (holdsForm ? "dialog" : "menu")) : role}
            tabIndex={role === ANCHORED_POPOVER_PROPS_ROLE.tooltip ? undefined : -1}
            data-popover-group={dismissGroup}
            aria-label={ariaLabel}
            aria-labelledby={title !== undefined && ariaLabel === undefined ? titleId : undefined}
            onKeyDown={isMenu ? onMenuKeyDown : undefined}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
          >
            <SurfaceLevelProvider level={surfaceLevel}>
              {title !== undefined && (
                <div id={titleId} className="surface-popover__title">
                  {title}
                </div>
              )}
              <div ref={body} className="scroll-frame__body">
                {children}
              </div>
            </SurfaceLevelProvider>
          </PopoverPanel>
        )}
      </AnimatePresence>
    </OverlayLayerScope>,
    root
  );
}

function menuFocusIndex(key: string, current: number, count: number): number {
  if (key === KEY.home) return 0;
  if (key === KEY.end) return count - 1;
  if (key === KEY.arrowDown) return (current + 1) % count;
  return current <= 0 ? count - 1 : current - 1;
}

function popoverTransition({
  reducedMotion,
  openInstantly
}: {
  reducedMotion: boolean;
  openInstantly: boolean;
}) {
  if (reducedMotion) return { duration: MOTION.reduced };
  return openInstantly ? { duration: 0 } : POPOVER_ENTER_TRANSITION;
}
