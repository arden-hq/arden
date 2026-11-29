import { useCallback, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useDragWidth, type DragWidthOptions } from "@/hooks/useDragWidth";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout } from "@/lib/react/observeLayout";

function placeHint(handle: HTMLElement, clientY: number): void {
  handle.style.setProperty("--resize-hint-y", `${clientY - handle.getBoundingClientRect().top}px`);
}

export function WorkspaceResizeHandle({
  label,
  className,
  place,
  ...drag
}: DragWidthOptions & {
  label: string;
  className?: string;
  place?: "rail";
}): React.JSX.Element {
  const handleRef = useRef<HTMLDivElement>(null);
  const onWidth = useCallback((width: number) => {
    handleRef.current?.setAttribute("aria-valuenow", String(Math.round(width)));
  }, []);
  const { onMouseDown, onDoubleClick, onKeyDown, onKeyEnd, measure } = useDragWidth({
    ...drag,
    onWidth
  });
  const sync = useCallback(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const { width, min, max } = measure();
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(Math.round(width)));
  }, [measure]);
  useAfterLayout(sync, [sync]);
  useEventListener(handleRef, "focus", sync);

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
      data-place={place}
    />
  );
}
