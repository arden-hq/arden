import type { ReactNode } from "react";
import clsx from "clsx";

export function ActionTime({
  side = "end",
  children
}: {
  readonly side?: "start" | "end";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      className={clsx(
        "board-message-actions__time [font:var(--type-meta)] px-1 text-muted tracking-[var(--tracking-title)] select-none",
        side === "start" && "order-first"
      )}
    >
      {children}
    </span>
  );
}
