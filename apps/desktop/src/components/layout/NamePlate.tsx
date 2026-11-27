import type { ReactNode } from "react";

export function NamePlate({
  lead,
  children
}: {
  lead: ReactNode;
  children: string;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 min-w-0 py-1.5 pr-2.5 pl-1 rounded-card bg-surface-soft">
      {lead}
      <span className="min-w-0 truncate text-base text-ink">{children}</span>
    </div>
  );
}
