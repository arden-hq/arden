import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";

export function MetricGrid({
  ruled = false,
  children
}: {
  ruled?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={clsx(
        "metric-grid grid gap-2",
        ruled
          ? "grid-cols-4 gap-x-8 max-[32.5rem]:grid-cols-2 [&>*+*]:before:inset-y-0 [&>*+*]:before:right-auto [&>*+*]:before:-left-4 [&>*+*]:before:w-px [&>*+*]:before:h-auto"
          : "grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]"
      )}
      data-ruled={ruled || undefined}
    >
      {children}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  detail,
  valueTitle
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  valueTitle?: string | undefined;
}): ReactElement {
  return (
    <div className="py-2.5 px-3 rounded-panel bg-[var(--metric-ground,var(--panel))] shadow-sm [&>*+*]:mt-1 [[data-ruled]>&]:p-0 [[data-ruled]>&]:rounded-none [[data-ruled]>&]:bg-transparent [[data-ruled]>&]:shadow-none">
      <div className="text-muted type-meta tabular-nums">{label}</div>
      <div
        className="text-subsection font-semibold leading-[var(--leading-title)] tracking-[var(--tracking-title)] tabular-nums [[data-ruled]>*>&]:mt-1.5 [[data-ruled]>*>&]:text-[length:var(--text-section)]"
        title={valueTitle}
      >
        {value}
      </div>
      {detail ? (
        <div className="mt-0.5 text-muted type-meta [[data-ruled]>*>&]:min-h-4 [[data-ruled]>*>&]:mt-1">
          {detail}
        </div>
      ) : null}
    </div>
  );
}
