import type { ReactElement, ReactNode } from "react";
import { encode } from "uqr";

export function QrCode({ value, label }: { value: string; label: string }): ReactElement {
  const { data, size } = encode(value, { border: 2 });
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg
      className="size-46 rounded-inner"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} className="fill-white" />
      <path d={path} className="fill-black" />
    </svg>
  );
}

export function QrPlaceholder({
  busy = false,
  children
}: {
  busy?: boolean;
  children?: ReactNode;
}): ReactElement {
  return (
    <div
      className="size-46 rounded-inner grid place-content-center gap-2 bg-surface-sunken"
      data-empty
      aria-busy={busy || undefined}
    >
      {children}
    </div>
  );
}
