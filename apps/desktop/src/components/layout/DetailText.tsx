import type { ReactElement, ReactNode } from "react";

export function DetailCrumb({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="text-muted text-metadata font-medium leading-[var(--leading-metadata)] tracking-[var(--tracking-caps)] lowercase">
      {children}
    </div>
  );
}

export function DetailIntro({ children }: { children: ReactNode }): ReactElement {
  return <div className="pt-1.5">{children}</div>;
}

export function DetailSummary({ children }: { children: ReactNode }): ReactElement {
  return <p className="min-h-5 text-muted text-label leading-[var(--leading-body)]">{children}</p>;
}

export function DetailNote({ children }: { children: ReactNode }): ReactElement {
  return <p className="text-muted text-metadata leading-[var(--leading-body)]">{children}</p>;
}

type MetaTextTag = "p" | "span" | "time";

export function MetaText({
  as = "span",
  id,
  dateTime,
  children
}: {
  as?: MetaTextTag;
  id?: string | undefined;
  dateTime?: string | undefined;
  children: ReactNode;
}): ReactElement {
  const Tag = as;
  return (
    <Tag
      id={id}
      className="my-0 text-muted text-metadata font-medium leading-[var(--leading-metadata)] tabular-nums"
      dateTime={as === "time" ? dateTime : undefined}
    >
      {children}
    </Tag>
  );
}

export function RunSummary({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="text-ink-soft text-metadata [[data-automation-activity-row][data-status=failed]_&]:text-bad [[data-automation-activity-row][data-status=skipped]_&]:text-muted">
      {children}
    </span>
  );
}
