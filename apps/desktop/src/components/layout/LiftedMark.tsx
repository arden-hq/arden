import type { ReactElement, ReactNode } from "react";
import { CORNER } from "./corners";

export function LiftedMark({ children }: { children: ReactNode }): ReactElement {
  return (
    <span
      className="grid place-items-center size-[var(--rail-space-height)] bg-[var(--panel)] shadow-sm cursor-grabbing"
      {...CORNER.row}
      aria-hidden
    >
      {children}
    </span>
  );
}
