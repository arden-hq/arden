import type { ReactNode } from "react";
import clsx from "clsx";
import { type InlineEdge, PLACEMENT } from "@/lib/dom/placement";

export function ActionTime({
  side = "end",
  children
}: {
  readonly side?: InlineEdge;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      className={clsx(
        "board-message-actions__time [font:var(--type-meta)] px-1 text-muted tracking-[var(--tracking-title)] select-none",
        side === PLACEMENT.start && "order-first"
      )}
    >
      {children}
    </span>
  );
}
