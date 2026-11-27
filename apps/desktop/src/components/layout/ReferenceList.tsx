import type { ReactElement, ReactNode } from "react";
import { ListRow, ROW_LIST, type ListRowProps } from "@/components/ui/ListRow";
import { RowList } from "./RowList";
import { Button } from "@/components/ui/Button";
import { withCssVars } from "@/lib/dom/cssVars";

const HISTORY_ROWS_STYLE = withCssVars({ "--history-item-gap": "var(--space-1)" });

export function ReferenceList({
  heading,
  children
}: {
  heading?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={`${ROW_LIST} [--row-body-gap:var(--space-0-5)] min-w-0 grid gap-2.5`}>
      {heading !== undefined && (
        <p className="my-0 px-[var(--row-content-inset)] text-muted [font:var(--type-meta)]">
          {heading}
        </p>
      )}
      <div className="grid gap-[var(--list-gap)] [&>.empty-line]:py-0 [&>.empty-line]:px-[var(--row-content-inset)]">
        {children}
      </div>
    </div>
  );
}

export function ReferenceRow({
  label,
  summary,
  metadata,
  lead,
  disabled,
  onClick,
  trigger,
  tooltip
}: {
  label: ReactNode;
  summary?: ReactNode;
  metadata?: ReactNode;
  lead?: ReactNode;
  disabled?: boolean;
  onClick: NonNullable<ListRowProps["onClick"]>;
  trigger?: Partial<
    Pick<
      ListRowProps,
      | "ref"
      | "onMouseEnter"
      | "onMouseLeave"
      | "onFocus"
      | "onBlur"
      | "onPointerDown"
      | "onClickCapture"
      | "aria-describedby"
      | "data-preview"
    >
  >;
  tooltip?: ReactNode;
}): ReactElement {
  return (
    <ListRow
      as="button"
      className="[--row-font-size:var(--text-body)] [--row-title-weight:var(--weight-medium)] [--row-detail-size:var(--text-label)] focus-visible:[--reveal:1] focus-visible:[--reveal-delay:0ms] [&_.list-row\_\_detail]:grid [&_.list-row\_\_detail]:gap-[var(--row-body-gap)] [&_.list-row\_\_detail]:whitespace-normal"
      density={summary != null || metadata != null ? "tall" : "regular"}
      label={
        lead === undefined ? (
          label
        ) : (
          <span className="flex min-w-0 items-center gap-[var(--row-gap-tight)] [&>svg]:flex-none [&>svg]:text-muted [&>span]:min-w-0 [&>span]:overflow-hidden [&>span]:text-ellipsis">
            {lead}
            <span>{label}</span>
          </span>
        )
      }
      tooltip={tooltip}
      detail={
        summary != null || metadata != null ? (
          <>
            {summary != null && (
              <span className="line-clamp-2 text-ink-soft leading-[var(--leading-body)] text-pretty">
                {summary}
              </span>
            )}
            {metadata != null && <span className="min-w-0 truncate">{metadata}</span>}
          </>
        ) : undefined
      }
      disabled={disabled}
      {...trigger}
      onClick={onClick}
    />
  );
}

export function HistoryRows({
  children,
  toggle
}: {
  children: ReactNode;
  toggle?: { label: string; onToggle: () => void } | undefined;
}): ReactElement {
  return (
    <div className="grid gap-6" style={HISTORY_ROWS_STYLE}>
      <RowList
        profile="history"
        columns={[
          { slot: "before-0", size: "content" },
          { slot: "body", size: "fill" },
          { slot: "meta", size: "content" }
        ]}
      >
        {children}
      </RowList>
      {toggle !== undefined && (
        <div className="[--hang-start:var(--button-pad-inline-sm)]">
          <Button variant="ghost" size="sm" onClick={toggle.onToggle}>
            {toggle.label}
          </Button>
        </div>
      )}
    </div>
  );
}

export function HistoryRow({
  time,
  actor,
  stat,
  onOpen
}: {
  time: string;
  actor: string;
  stat: ReactNode;
  onOpen: (trigger: HTMLButtonElement) => void;
}): ReactElement {
  return (
    <ListRow
      as="button"
      className="[--row-pad-block:var(--space-2)] text-muted [font:var(--type-meta-strong)] tabular-nums"
      label={actor}
      before={[time]}
      meta={stat}
      tooltip={`${time}, show diff`}
      onClick={(event) => {
        if (event.currentTarget instanceof HTMLButtonElement) onOpen(event.currentTarget);
      }}
    />
  );
}
