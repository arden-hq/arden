import type { ReactElement, ReactNode } from "react";

export function IconTile({ children }: { children: ReactNode }): ReactElement {
  return (
    <span
      className="grid size-12 place-items-center rounded-panel bg-[color-mix(in_srgb,var(--ink)_8%,var(--paper))] text-ink-soft"
      aria-hidden
    >
      {children}
    </span>
  );
}
