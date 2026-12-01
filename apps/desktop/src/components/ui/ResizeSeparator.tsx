import "@/components/layout/overhang.css";
import { useRef } from "react";
import { haptic } from "@/lib/desktop/haptics";
import { useAfterLayout } from "@/lib/react/observeLayout";

const KEY_STEP = 24;
type ResizeDetent = "min" | "max" | "default" | null;

export function ResizeSeparator({
  label,
  value,
  min,
  max,
  reset,
  onResize
}: {
  label: string;
  value: number;
  min: number;
  max: () => number;
  reset: number;
  onResize: (next: number) => void;
}): React.JSX.Element {
  const separator = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; value: number; last: number; detent: ResizeDetent } | undefined>(
    undefined
  );
  useAfterLayout(() => {
    separator.current?.setAttribute("aria-valuemax", String(Math.round(max())));
  });
  return (
    <div
      role="separator"
      data-overhang="strip"
      aria-orientation="horizontal"
      aria-label={label}
      tabIndex={0}
      ref={separator}
      aria-valuemin={min}
      aria-valuenow={value}
      className="z-[2] cursor-row-resize touch-none after:content-[''] after:absolute after:top-1 after:inset-x-0 after:h-0.5 after:bg-transparent hover:after:bg-muted focus-visible:after:bg-muted"
      onPointerDown={(event) => {
        const upper = max();
        let initialDetent: ResizeDetent = null;
        if (value <= min) initialDetent = "min";
        else if (value >= upper) initialDetent = "max";
        else if (Math.abs(value - reset) <= 2) initialDetent = "default";
        drag.current = { y: event.clientY, value, last: value, detent: initialDetent };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active) return;
        const upper = max();
        const next = Math.max(min, Math.min(upper, active.value + active.y - event.clientY));
        const crossedReset =
          (active.last < reset && next >= reset) || (active.last > reset && next <= reset);
        if (next <= min) {
          if (active.detent !== "min") {
            active.detent = "min";
            haptic("alignment");
          }
        } else if (next >= upper) {
          if (active.detent !== "max") {
            active.detent = "max";
            haptic("alignment");
          }
        } else if (crossedReset || Math.abs(next - reset) <= 2) {
          if (active.detent !== "default") {
            active.detent = "default";
            haptic("alignment");
          }
        } else {
          active.detent = null;
        }
        active.last = next;
        onResize(next);
      }}
      onPointerUp={() => {
        drag.current = undefined;
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onDoubleClick={() => {
        haptic("alignment");
        onResize(reset);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home") return;
        event.preventDefault();
        onResize(
          event.key === "Home" ? reset : value + (event.key === "ArrowUp" ? KEY_STEP : -KEY_STEP)
        );
      }}
    />
  );
}
