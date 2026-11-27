import type { ReactNode } from "react";

export function TabsGroup({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="relative z-[var(--z-raised)] [&+&]:mt-3" role="group" aria-label={label}>
      <div className="h-[var(--control-size-sm)] px-3 flex items-center text-muted [font:var(--type-rail-group)]">
        {label}
      </div>
      {children}
    </div>
  );
}
