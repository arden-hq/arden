import "@/components/layout/space-peek-layout.css";
import type { ReactNode } from "react";
import clsx from "clsx";
import { Card } from "@/components/layout/Layout";
import { ROW_LIST } from "@/components/ui/ListRow";

export function SpaceEditorialHeader({
  orb,
  title,
  close,
  brief,
  doors
}: {
  readonly orb: ReactNode;
  readonly title: string;
  readonly close: ReactNode;
  readonly brief?: ReactNode;
  readonly doors?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="relative z-10 grid gap-2.5 pt-1 pb-0.5 min-w-0">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {orb}
          <h2 className="relative z-10 my-0 min-w-0 truncate text-[length:var(--text-lede)] leading-[var(--leading-section)] font-medium tracking-[var(--tracking-heading)] text-ink">
            {title}
          </h2>
        </div>
        <div className="relative z-10 flex-none -me-1.5">{close}</div>
      </div>
      {brief != null && <div className="relative z-10 min-w-0">{brief}</div>}
      {doors != null && (
        <div className="relative z-10 flex flex-wrap items-center gap-1 -ms-[0.4375rem] -me-1 min-w-0">
          {doors}
        </div>
      )}
    </div>
  );
}

export function SpaceListCard({
  label,
  children
}: {
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Card kind="rows" label={label}>
      <div className="space-editorial-rows flex flex-col gap-[var(--list-gap)] min-w-0">
        {children}
      </div>
    </Card>
  );
}

export function SpaceFocalCard({
  label,
  count,
  action,
  children
}: {
  readonly label: string;
  readonly count?: number | undefined;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Card kind="rows" label={label}>
      <div className="space-editorial-rows flex flex-col gap-[var(--list-gap)] min-w-0">
        <div className="flex items-center justify-between gap-2 min-h-[var(--control-size-sm)] ps-[var(--card-row-inset)] pe-0">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <h3 className="my-0 text-label font-medium text-muted">{label}</h3>
            {count !== undefined && count > 0 && (
              <span className="text-metadata text-muted tabular-nums">{count}</span>
            )}
          </div>
          {action != null && <div className="flex-none">{action}</div>}
        </div>
        {children}
      </div>
    </Card>
  );
}

export function SpaceOpenSection({
  label,
  ariaLabel,
  count,
  action,
  divider = false,
  children
}: {
  readonly label?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly count?: number | undefined;
  readonly action?: ReactNode;
  readonly divider?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      className="grid gap-1 min-w-0 [--hang-start:var(--card-inset)] [--hang-end:var(--card-inset)]"
      aria-label={ariaLabel ?? label}
    >
      {divider && <div role="separator" className="h-px mb-2 bg-[var(--line)]" />}
      {label !== undefined && (
        <div className="flex items-center justify-between gap-2 min-h-[var(--control-size-xs)]">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <h3 className="my-0 text-metadata font-medium text-muted">{label}</h3>
            {count !== undefined && count > 0 && (
              <span className="text-metadata text-muted tabular-nums">{count}</span>
            )}
          </div>
          {action != null && <div className="flex-none -me-2">{action}</div>}
        </div>
      )}
      <div
        className={clsx(
          "space-editorial-open flex flex-col gap-[var(--list-gap)] min-w-0",
          ROW_LIST
        )}
      >
        {children}
      </div>
    </section>
  );
}
