import type { ReactElement, ReactNode } from "react";
import { encode } from "uqr";
import "./qr-code.css";

export function QrCode({ value, label }: { value: string; label: string }): ReactElement {
  const { data, size } = encode(value, { border: 2 });
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg
      className="qr-code"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} className="qr-code__light" />
      <path d={path} className="qr-code__dark" />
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
    <div className="qr-code" data-empty aria-busy={busy || undefined}>
      {children}
    </div>
  );
}
