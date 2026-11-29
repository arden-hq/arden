import { AnnotationMark } from "@/components/layout/Annotation";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { moveRegion, resizeRegion, type Frame, type Handle } from "./capture";
import { type Region } from "./model";

type DragHandle = Handle | "move";

const MINIMUM = 0.008;

export function FeedbackMark({
  region,
  number,
  frame,
  active,
  disabled,
  onActivate,
  onChange,
  onCommit
}: {
  region: Region;
  number: number;
  frame: Frame;
  active: boolean;
  disabled?: boolean | undefined;
  onActivate: () => void;
  onChange: (region: Region) => void;
  onCommit: (region: Region) => void;
}): React.JSX.Element {
  const drag = useRef<{ x: number; y: number; region: Region; handle: DragHandle } | undefined>(
    undefined
  );
  const latest = useRef(region);
  function start(event: ReactPointerEvent<HTMLElement>, handle: DragHandle): void {
    if (disabled || event.button !== 0) return;
    onActivate();
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, region, handle };
    latest.current = region;
  }
  function move(event: ReactPointerEvent<HTMLElement>): void {
    const origin = drag.current;
    if (!origin) return;
    event.stopPropagation();
    const dx = (event.clientX - origin.x) / frame.width;
    const dy = (event.clientY - origin.y) / frame.height;
    const next =
      origin.handle === "move"
        ? moveRegion(origin.region, dx, dy)
        : resizeRegion(origin.region, origin.handle, dx, dy, MINIMUM);
    latest.current = next;
    onChange(next);
  }
  function finish(event: ReactPointerEvent<HTMLElement>): void {
    if (!drag.current) return;
    event.stopPropagation();
    drag.current = undefined;
    if (latest.current !== region) onCommit(latest.current);
  }
  const box =
    region.kind === "area"
      ? { x: region.x, y: region.y, width: region.width, height: region.height }
      : { x: region.x, y: region.y };
  return (
    <AnnotationMark
      box={box}
      number={number}
      active={active}
      disabled={disabled}
      label={`Comment ${number}. Drag to move, arrow keys to adjust.`}
      grip={(handle) => ({
        onPointerDown: (event) => start(event, handle),
        onPointerMove: move,
        onPointerUp: finish,
        onPointerCancel: finish
      })}
      onPointerDown={(event) => start(event, "move")}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onActivate();
          return;
        }
        if (disabled || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key))
          return;
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const delta = arrowDelta(event.key, step);
        const next = moveRegion(region, delta.x / frame.width, delta.y / frame.height);
        onChange(next);
        onCommit(next);
      }}
    />
  );
}

function arrowDelta(key: string, step: number): { x: number; y: number } {
  switch (key) {
    case "ArrowLeft":
      return { x: -step, y: 0 };
    case "ArrowRight":
      return { x: step, y: 0 };
    case "ArrowUp":
      return { x: 0, y: -step };
    case "ArrowDown":
      return { x: 0, y: step };
    default:
      return { x: 0, y: 0 };
  }
}
