import { Button } from "@/components/ui/Button";
import type { ValueTable } from "@/lib/valueTable";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { moveRegion, resizeRegion, type Frame, type Handle } from "./capture";
import { REGION_KIND, type Region } from "./model";
import { KEY } from "@/lib/dom/keys";

type DragHandle = Handle | "move";

const DRAG_HANDLE: ValueTable<DragHandle> = {
  ne: "ne",
  nw: "nw",
  sw: "sw",
  se: "se",
  move: "move"
};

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
      origin.handle === DRAG_HANDLE.move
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
  const style =
    region.kind === REGION_KIND.area
      ? {
          left: `${region.x * 100}%`,
          top: `${region.y * 100}%`,
          width: `${region.width * 100}%`,
          height: `${region.height * 100}%`
        }
      : { left: `${region.x * 100}%`, top: `${region.y * 100}%` };
  return (
    <Button
      variant="bare"
      data-feedback-ui
      data-active={active || undefined}
      className={
        region.kind === REGION_KIND.area
          ? "feedback-mark feedback-mark-area"
          : "feedback-mark feedback-mark-point"
      }
      style={style}
      tabIndex={disabled ? -1 : 0}
      aria-label={`Comment ${number}. Drag to move, arrow keys to adjust.`}
      onPointerDown={(event) => start(event, "move")}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={(event) => {
        if (event.key === KEY.enter || event.key === KEY.space) {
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
    >
      <span className="feedback-mark-number">{number}</span>
      {region.kind === REGION_KIND.area &&
        active &&
        (["nw", "ne", "sw", "se"] as const).map((handle) => (
          <span
            key={handle}
            className="feedback-mark-grip"
            data-handle={handle}
            // oxlint-disable-next-line react-hooks-js/refs -- the handle's callback touches refs; no render read happens
            onPointerDown={(event) => start(event, handle)}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={finish}
          />
        ))}
    </Button>
  );
}

function arrowDelta(key: string, step: number): { x: number; y: number } {
  switch (key) {
    case KEY.arrowLeft:
      return { x: -step, y: 0 };
    case KEY.arrowRight:
      return { x: step, y: 0 };
    case KEY.arrowUp:
      return { x: 0, y: -step };
    case KEY.arrowDown:
      return { x: 0, y: step };
    default:
      return { x: 0, y: 0 };
  }
}
