import type { ReactElement, ReactNode } from "react";

export function IdLine({
  label,
  id,
  action
}: {
  label: string;
  id: string;
  action: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-1 items-center gap-2 min-w-0 whitespace-nowrap">
      <span>{label}</span>
      <code
        title={id}
        className="flex-1 min-w-0 truncate text-ink-soft font-mono text-metadata font-medium leading-[var(--leading-metadata)]"
      >
        {id}
      </code>
      {action}
    </div>
  );
}
