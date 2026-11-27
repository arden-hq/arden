import type { ReactElement, ReactNode } from "react";
import { CORNER } from "./corners";

export function MultiChoiceGroup({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="multi-choice inline-flex gap-0.5 p-0.5 rounded-control bg-[var(--well)] [--surface-radius:var(--r-control)] [--surface-inset:var(--space-0-5)]"
      {...CORNER.control}
      role="group"
      aria-label={label}
    >
      {children}
    </div>
  );
}

export function MultiChoiceOption({
  label,
  pressed,
  onClick,
  children
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      className="min-w-[var(--control-size-sm)] h-5 px-1 text-muted text-xs font-medium transition-colors duration-fast ease-out aria-[pressed=true]:text-ink aria-[pressed=true]:bg-[var(--control-selected-bg)] aria-[pressed=true]:shadow-[0_0_0_1px_light-dark(var(--shadow-edge),transparent)]"
      {...CORNER.fill}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
