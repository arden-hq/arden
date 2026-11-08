import type { ReactNode } from "react";
import "@/components/layout/navigation.css";

export function TabsGroup({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="arden-tabs-group" role="group" aria-label={label}>
      <div className="arden-tabs-group__label">{label}</div>
      {children}
    </div>
  );
}
