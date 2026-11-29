import "@/components/layout/overhang.css";
import { useRef } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";

const KEY_STEP = 24;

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
  const drag = useRef<{ y: number; value: number } | undefined>(undefined);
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
        drag.current = { y: event.clientY, value };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        if (drag.current) onResize(drag.current.value + drag.current.y - event.clientY);
      }}
      onPointerUp={() => {
        drag.current = undefined;
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onDoubleClick={() => onResize(reset)}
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
