import type { ReactNode } from "react";

export function ActionTime({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="board-message-actions__time type-meta tabular-nums px-0.5 text-muted tracking-[var(--tracking-title)] select-none">
      {children}
    </span>
  );
}
