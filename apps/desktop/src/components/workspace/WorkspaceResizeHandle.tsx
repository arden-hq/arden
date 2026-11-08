import { useCallback, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useDragWidth, type DragWidthOptions } from "@/hooks/useDragWidth";

function placeHint(handle: HTMLElement, clientY: number): void {
  handle.style.setProperty("--resize-hint-y", `${clientY - handle.getBoundingClientRect().top}px`);
}

export function WorkspaceResizeHandle({
  label,
  className,
  ...drag
}: DragWidthOptions & {
  label: string;
  className?: string;
}) {
  const handleRef = useRef<HTMLDivElement>(null);
  const onWidth = useCallback((width: number) => {
    handleRef.current?.setAttribute("aria-valuenow", String(Math.round(width)));
  }, []);
  const { onMouseDown, onDoubleClick, onKeyDown, onKeyEnd, measure } = useDragWidth({
    ...drag,
    onWidth
  });
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const sync = () => {
      if (!handle) return;
      const { width, min, max } = measure();
      handle.setAttribute("aria-valuemin", String(min));
      handle.setAttribute("aria-valuemax", String(max));
      handle.setAttribute("aria-valuenow", String(Math.round(width)));
    };
    sync();
    handle?.addEventListener("focus", sync);
    return () => handle?.removeEventListener("focus", sync);
  }, [measure]);

  const onHandleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    handle.dataset.dragging = "";
    const onMove = (moveEvent: MouseEvent) => placeHint(handle, moveEvent.clientY);
    const onUp = () => {
      delete handle.dataset.dragging;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    onMouseDown(event);
  };

  return (
    <div
      ref={handleRef}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      onMouseMove={(event) => placeHint(event.currentTarget, event.clientY)}
      onMouseDown={onHandleMouseDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyEnd}
      onBlur={onKeyEnd}
      className={className ? `arden-resize-handle ${className}` : "arden-resize-handle"}
      data-edge={drag.edge}
    />
  );
}
