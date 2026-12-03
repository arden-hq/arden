import type { JSX, ReactNode, Ref } from "react";
import { Caption } from "@/components/ui/Caption";

export function ComposerPickerLayout({
  ref,
  children
}: {
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      ref={ref}
      className="surface-panel surface-popover [--surface-inset:var(--space-1-5)] absolute inset-x-[var(--content-gutter)] bottom-full mb-2 overflow-hidden"
    >
      {children}
    </div>
  );
}

export function ComposerPickerSection({
  title,
  children
}: {
  title?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-y-[var(--list-gap)] p-[var(--surface-inset)] [&>.list-row]:[--row-pad-inline:var(--space-2)] [&>.list-row]:[--row-lead-size:var(--row-lead-glyph)] [&>.list-row]:[--row-gap:var(--row-gap-regular)]">
      {title !== undefined && (
        <Caption
          as="div"
          className="pt-0.5 pb-1 px-[calc(var(--space-2)+var(--row-lead-glyph)+var(--row-gap-regular))] select-none"
        >
          {title}
        </Caption>
      )}
      {children}
    </div>
  );
}

export function ComposerPickerStatus({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div
      className="py-2 px-[calc(var(--surface-inset)+var(--space-2)+var(--row-lead-glyph)+var(--row-gap-regular))] text-muted text-metadata"
      role="status"
    >
      {children}
    </div>
  );
}

export function ComposerPickerFooter({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="flex items-center gap-3 py-1.5 px-[calc(var(--surface-inset)+var(--space-2)+var(--row-lead-glyph)+var(--row-gap-regular))] bg-[color-mix(in_oklab,var(--panel-soft)_60%,transparent)] text-muted text-[length:var(--text-2xs)] select-none [&>:last-child]:ms-auto [&>:is(:first-child,:last-child)]:shrink-0">
      {children}
    </div>
  );
}

export function ComposerPickerHint({
  icon,
  label
}: {
  icon: ReactNode;
  label: string;
}): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0 whitespace-nowrap [&>:last-child]:overflow-hidden [&>:last-child]:text-ellipsis">
      <span className="shrink-0 inline-flex items-center justify-center min-w-4 h-4 px-1 border border-line rounded-mark bg-surface text-muted text-[length:var(--text-2xs)]">
        {icon}
      </span>
      <span>{label}</span>
    </span>
  );
}
