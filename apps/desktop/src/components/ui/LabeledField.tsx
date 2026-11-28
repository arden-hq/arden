import type { ReactNode } from "react";

export function LabeledField({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} className="grid gap-1.5">
      <span className="text-fixed-label leading-[calc(1.25/0.875)] font-medium tracking-[var(--tracking-title)] text-ink-soft">
        {label}
      </span>
      {children}
    </div>
  );
}
