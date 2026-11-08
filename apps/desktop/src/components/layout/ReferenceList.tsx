import type { ReactElement, ReactNode } from "react";
import { ListRow, ROW_LIST, type ListRowProps } from "@/components/ui/ListRow";
import { RowList } from "./RowList";
import { Button } from "@/components/ui/Button";
import "./reference-list.css";

export function ReferenceList({
  heading,
  children
}: {
  heading?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={`reference-list ${ROW_LIST}`}>
      {heading !== undefined && <p className="reference-list__heading">{heading}</p>}
      <div className="reference-list__items">{children}</div>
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
      className="reference-row"
      density={summary != null || metadata != null ? "tall" : "regular"}
      label={
        lead === undefined ? (
          label
        ) : (
          <span className="reference-row__label">
            {lead}
            <span>{label}</span>
          </span>
        )
      }
      tooltip={tooltip}
      detail={
        summary != null || metadata != null ? (
          <>
            {summary != null && <span className="reference-row__summary">{summary}</span>}
            {metadata != null && <span className="reference-row__metadata">{metadata}</span>}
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
    <div className="history-rows">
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
        <div className="history-rows__toggle">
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
      className="history-row"
      label={actor}
      before={[time]}
      meta={stat}
      tooltip={`${time} — show diff`}
      onClick={(event) => {
        if (event.currentTarget instanceof HTMLButtonElement) onOpen(event.currentTarget);
      }}
    />
  );
}
