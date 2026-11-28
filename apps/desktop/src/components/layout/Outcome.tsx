import type { ReactElement, ReactNode } from "react";

export function Outcome({
  icon,
  title,
  note
}: {
  icon: ReactNode;
  title: string;
  note: string;
}): ReactElement {
  return (
    <div className="grid justify-items-start gap-y-1.5">
      <div
        className="flex items-center gap-2 type-[var(--weight-medium)_var(--text-body)/1.4_var(--sans)] text-ink [&_svg]:text-ok"
        role="status"
      >
        {icon}
        {title}
      </div>
      <p className="my-0 text-metadata leading-[var(--leading-metadata)] text-muted">{note}</p>
    </div>
  );
}
