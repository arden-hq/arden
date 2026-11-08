import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";

const PREVIEW_MARGIN = 12;
const PREVIEW_TOP_INSET = 44;
const DRAG_THRESHOLD = 4;

export type PreviewPosition = { x: number; y: number };
type Size = { width: number; height: number; topOverflow?: number };

export function usePreviewPosition({
  position,
  onPositionChange,
  width,
  height,
  topOverflow = 0
}: {
  position: PreviewPosition | null;
  onPositionChange: (position: PreviewPosition) => void;
  width: number;
  height: number;
  topOverflow?: number;
}) {
  const size = { width, height, topOverflow };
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
  const [dragging, setDragging] = useState(false);
  const [pointerActive, setPointerActive] = useState(false);
  const onPositionChangeRef = useRef(onPositionChange);
  useLayoutEffect(() => {
    onPositionChangeRef.current = onPositionChange;
  }, [onPositionChange]);

  const positionX = position?.x;
  const positionY = position?.y;
  useLayoutEffect(() => {
    if (dragRef.current !== null) return;
    const next = inside(
      positionX === undefined || positionY === undefined
        ? defaultPosition({ width, height, topOverflow })
        : { x: positionX, y: positionY },
      { width, height, topOverflow }
    );
    positionRef.current = next;
    setCurrentPosition(next);
  }, [positionX, positionY, width, height, topOverflow]);

  useEffect(() => {
    const onResize = () => {
      if (dragRef.current !== null) return;
      const next = inside(positionRef.current, { width, height, topOverflow });
      positionRef.current = next;
      setCurrentPosition(next);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [width, height, topOverflow]);

  const finishPointer = useCallback((pointerId: number) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;
    setPointerActive(false);
    if (!drag.moved) return;
    setDragging(false);
    onPositionChangeRef.current(positionRef.current);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest("button"))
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

  useEffect(() => {
    if (!pointerActive) return;
    const finishWindow = (event: PointerEvent) => {
      finishPointer(event.pointerId);
    };
    const finishMouse = () => {
      if (dragRef.current !== null) finishPointer(dragRef.current.pointerId);
    };
    window.addEventListener("pointerup", finishWindow, true);
    window.addEventListener("pointercancel", finishWindow, true);
    window.addEventListener("mouseup", finishMouse, true);
    window.addEventListener("blur", finishMouse);
    return () => {
      window.removeEventListener("pointerup", finishWindow, true);
      window.removeEventListener("pointercancel", finishWindow, true);
      window.removeEventListener("mouseup", finishMouse, true);
      window.removeEventListener("blur", finishMouse);
    };
  }, [pointerActive, finishPointer]);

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

  return {
    currentPosition,
    dragging,
    settling: false,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onKeyDown
    }
  };
}

export type PreviewDragHandlers = ReturnType<typeof usePreviewPosition>["handlers"];

function defaultPosition(size: Size): PreviewPosition {
  return {
    x: window.innerWidth - size.width - PREVIEW_MARGIN,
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
