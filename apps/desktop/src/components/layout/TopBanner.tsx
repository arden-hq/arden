import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { POSE_PORTALED_POPOVER_IN, POSE_PORTALED_POPOVER_OUT } from "@/lib/motion/tokens";

export function TopBanner({
  sidebarHidden,
  children
}: {
  sidebarHidden: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <PresenceRise
      from={POSE_PORTALED_POPOVER_IN}
      to={POSE_PORTALED_POPOVER_OUT}
      className={clsx(
        "fixed top-[calc(var(--shell-titlebar-height)+var(--row-inset))] -translate-x-1/2 z-[var(--z-panel-overlay)] flex items-center gap-2.5 py-2 pr-2 pl-3.5 rounded-panel bg-[var(--card)] shadow-[var(--shadow-3),0_0_0_1px_var(--line)] [&:not(:has(.arden-button))]:min-h-11",
        sidebarHidden
          ? "left-[50vw] w-[min(100vw-2*var(--space-6),var(--reading-width))]"
          : "left-[calc(var(--sidebar-width)+(100vw-var(--sidebar-width))/2)] w-[min(100vw-var(--sidebar-width)-2*var(--space-6),var(--reading-width))]"
      )}
      data-sidebar-hidden={sidebarHidden ? "true" : "false"}
      role="status"
    >
      {children}
    </PresenceRise>
  );
}

export function BannerText({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="flex-1 min-w-0 truncate [font:var(--type-body)] text-ink [&>span]:text-muted">
      {children}
    </span>
  );
}
