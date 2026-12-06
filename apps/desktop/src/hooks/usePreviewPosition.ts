import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import { after } from "@/lib/dom/schedule";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";

const PREVIEW_MARGIN = 12;
const PREVIEW_TOP_INSET = 64;
const PREVIEW_BOTTOM_INSET = 88;
const DRAG_THRESHOLD = 4;

export type PreviewPosition = { x: number; y: number };
type PreviewAnchor = "top-right" | "bottom-right";
type Size = { width: number; height: number; topOverflow?: number; anchor?: PreviewAnchor };

export type UsePreviewPositionResult = {
  currentPosition: PreviewPosition;
  dragging: boolean;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  };
};

export function usePreviewPosition({
  position,
  onPositionChange,
  width,
  height,
  topOverflow = 0,
  anchor = "top-right"
}: {
  position: PreviewPosition | null;
  onPositionChange: (position: PreviewPosition) => void;
  width: number;
  height: number;
  topOverflow?: number;
  anchor?: PreviewAnchor;
}): UsePreviewPositionResult {
  const size = { width, height, topOverflow, anchor };
  const [currentPosition, setCurrentPosition] = useState(() =>
    inside(position ?? defaultPosition(size), size)
  );
  const positionRef = useRef(currentPosition);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: PreviewPosition;
    moved: boolean;
  } | null>(null);
  const swallowClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [pointerActive, setPointerActive] = useState(false);
  const onPositionChangeRef = useLatest(onPositionChange);

  const positionX = position?.x;
  const positionY = position?.y;
  useAfterLayout(() => {
    if (dragRef.current !== null) return;
    const next = inside(
      positionX === undefined || positionY === undefined
        ? defaultPosition({ width, height, topOverflow, anchor })
        : { x: positionX, y: positionY },
      { width, height, topOverflow, anchor }
    );
    positionRef.current = next;
    setCurrentPosition((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
  }, [positionX, positionY, width, height, topOverflow, anchor]);

  useEventListener(window, "resize", () => {
    if (dragRef.current !== null) return;
    const next = inside(position ?? defaultPosition(size), size);
    positionRef.current = next;
    setCurrentPosition((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
  });

  const finishPointer = useCallback(
    (pointerId: number) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== pointerId) return;
      dragRef.current = null;
      setPointerActive(false);
      if (!drag.moved) return;
      swallowClick.current = true;
      after(0, () => {
        swallowClick.current = false;
      });
      setDragging(false);
      onPositionChangeRef.current(positionRef.current);
    },
    [onPositionChangeRef]
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      (button !== null && button.getAttribute("data-drag-surface") !== "true")
    )
      return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: positionRef.current,
      moved: false
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPointerActive(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD)
        return;
      drag.moved = true;
      setDragging(true);
    }
    const next = inside(
      {
        x: drag.origin.x + event.clientX - drag.startX,
        y: drag.origin.y + event.clientY - drag.startY
      },
      size
    );
    positionRef.current = next;
    setCurrentPosition(next);
  };

  const finishWindow = (event: PointerEvent) => {
    finishPointer(event.pointerId);
  };
  const finishMouse = () => {
    if (dragRef.current !== null) finishPointer(dragRef.current.pointerId);
  };
  useEventListener(window, "pointerup", finishWindow, { capture: true, enabled: pointerActive });
  useEventListener(window, "pointercancel", finishWindow, {
    capture: true,
    enabled: pointerActive
  });
  useEventListener(window, "mouseup", finishMouse, { capture: true, enabled: pointerActive });
  useEventListener(window, "blur", finishMouse, { enabled: pointerActive });

  const finish = (event: ReactPointerEvent<HTMLElement>) => finishPointer(event.pointerId);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || dragRef.current !== null) return;
    const steps: Record<string, PreviewPosition> = {
      ArrowLeft: { x: -16, y: 0 },
      ArrowRight: { x: 16, y: 0 },
      ArrowUp: { x: 0, y: -16 },
      ArrowDown: { x: 0, y: 16 }
    };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = inside(
      { x: positionRef.current.x + step.x, y: positionRef.current.y + step.y },
      size
    );
    positionRef.current = next;
    setCurrentPosition(next);
    onPositionChangeRef.current(next);
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    currentPosition,
    dragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onKeyDown,
      onClickCapture
    }
  };
}

export type PreviewDragHandlers = ReturnType<typeof usePreviewPosition>["handlers"];

function defaultPosition(size: Size): PreviewPosition {
  const x = window.innerWidth - size.width - PREVIEW_MARGIN;
  if (size.anchor === "bottom-right") {
    return {
      x,
      y: Math.max(
        PREVIEW_TOP_INSET + (size.topOverflow ?? 0),
        window.innerHeight - size.height - PREVIEW_BOTTOM_INSET
      )
    };
  }
  return {
    x,
    y: PREVIEW_TOP_INSET + (size.topOverflow ?? 0)
  };
}

function inside(position: PreviewPosition, size: Size): PreviewPosition {
  const topInset = PREVIEW_TOP_INSET + (size.topOverflow ?? 0);
  return {
    x: Math.min(
      Math.max(PREVIEW_MARGIN, window.innerWidth - size.width - PREVIEW_MARGIN),
      Math.max(PREVIEW_MARGIN, position.x)
    ),
    y: Math.min(
      Math.max(topInset, window.innerHeight - size.height - PREVIEW_MARGIN),
      Math.max(topInset, position.y)
    )
  };
}
