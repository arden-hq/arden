import type { AppSettingsTargetId } from "@arden-hq/protocol/destinations";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { ChevronRight } from "@/components/icons";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import type { EndKind, LineEnd } from "@/components/ui/lineEnd";
import { ICON } from "@/lib/theme/icons";

export { SettingsRows } from "./Layout";

export function SettingRow({
  title,
  detail,
  control,
  lead,
  progress,
  anchor
}: {
  title: ReactNode;
  detail?: ReactNode;
  control: ReactNode;
  lead?: ReactNode;
  progress?: ReactNode;
  anchor?: AppSettingsTargetId | undefined;
}): React.JSX.Element {
  return (
    <ListRow
      data-settings-row="setting"
      data-setting-anchor={anchor}
      data-lead={lead == null ? undefined : ""}
      data-progress={progress == null ? undefined : ""}
      lead={lead}
      label={title}
      detail={
        progress == null ? (
          detail
        ) : (
          <>
            <span className="block my-1">{progress}</span>
            {detail}
          </>
        )
      }
      end={{ kind: "value", node: control }}
    />
  );
}

export function DependentSettingRow({
  title,
  tag,
  detail,
  control,
  lead,
  quiet,
  anchor
}: {
  title: string;
  tag?: ReactNode;
  detail?: ReactNode;
  control: ReactNode;
  lead?: ReactNode;
  quiet?: boolean;
  anchor?: AppSettingsTargetId | undefined;
}): React.JSX.Element {
  return (
    <ListRow
      data-settings-row="dependent"
      data-setting-anchor={anchor}
      data-row-joined=""
      data-lead={lead == null ? undefined : ""}
      lead={lead}
      quiet={quiet}
      label={title}
      tag={tag == null ? undefined : <Badge variant="ghost">{tag}</Badge>}
      detail={detail}
      end={{ kind: "value", node: control }}
    />
  );
}

export function DependentSettingHint({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div
      className="setting-row-hint py-0.5 pb-1 text-muted text-[length:var(--text-label)] [&>span]:[grid-column:body/end]"
      data-row-joined=""
    >
      <span>{children}</span>
    </div>
  );
}

const DATA_COLUMNS = {
  connection: "connection",
  account: "account",
  tool: "tool",
  skill: "skill",
  recipe: "recipe",
  archive: "archive",
  file: "file",
  model: "model",
  place: "place",
  rule: "rule"
} as const;
type DataColumns = (typeof DATA_COLUMNS)[keyof typeof DATA_COLUMNS];

interface DataRowBase {
  columns: DataColumns;
  lead?: ReactNode;
  title: ReactNode;
  tag?: ReactNode;
  sub?: ReactNode;
  cell?: ReactNode;
  selected?: boolean;
  wrap?: boolean;
  muted?: boolean;
  onContextMenu?: ((event: MouseEvent<HTMLDivElement>) => void) | undefined;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

interface DataRowProps extends DataRowBase {
  end?: ReactNode;
  endKind?: EndKind;
  onOpen?: (() => void) | undefined;
}

function isInteractiveDescendant(target: EventTarget | null, row: EventTarget): boolean {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest("button, a, input, select, textarea");
  return interactive !== null && interactive !== row;
}

export function SettingsDataRow({
  columns,
  lead,
  title,
  tag,
  sub,
  cell,
  end,
  endKind = "value",
  selected,
  wrap,
  muted,
  onContextMenu,
  onKeyDown,
  onOpen
}: DataRowProps): React.JSX.Element {
  const hasLead =
    columns === DATA_COLUMNS.connection ||
    columns === DATA_COLUMNS.archive ||
    columns === DATA_COLUMNS.rule;
  const hasCell = columns !== DATA_COLUMNS.skill && columns !== DATA_COLUMNS.archive;
  const keepsEnd =
    columns !== DATA_COLUMNS.model &&
    columns !== DATA_COLUMNS.place &&
    columns !== DATA_COLUMNS.tool;
  const hasEnd = end !== undefined;
  let rowEnd: LineEnd | undefined;
  if (onOpen !== undefined && columns === DATA_COLUMNS.connection) {
    rowEnd = {
      kind: "chevron",
      node: hasEnd ? (
        <span className="inline-flex items-center justify-end gap-[var(--space-2)]">
          {end}
          <ChevronRight size={ICON.SM} aria-hidden />
        </span>
      ) : (
        <ChevronRight size={ICON.SM} aria-hidden />
      )
    };
  } else if (hasEnd || keepsEnd) {
    rowEnd = { kind: endKind, node: end };
  }
  const opensWithEnd = onOpen !== undefined && hasEnd;
  let handleClick: ((event: MouseEvent<HTMLElement>) => void) | undefined;
  if (onOpen !== undefined) {
    handleClick = opensWithEnd
      ? (event: MouseEvent<HTMLElement>) => {
          if (isInteractiveDescendant(event.target, event.currentTarget)) return;
          onOpen();
        }
      : onOpen;
  }
  return (
    <ListRow
      as={onOpen !== undefined && !opensWithEnd ? "button" : "div"}
      pressable={opensWithEnd}
      onClick={handleClick}
      data-settings-row="data"
      data-setting-columns={columns}
      data-muted={muted ? "" : undefined}
      interactive
      reveal
      selected={selected}
      wrap={wrap}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      lead={hasLead ? <>{lead}</> : undefined}
      label={title}
      tag={tag == null ? undefined : <Badge variant="ghost">{tag}</Badge>}
      detail={sub}
      cell={hasCell ? <>{cell}</> : undefined}
      end={rowEnd}
    />
  );
}

export function SettingsDataHead({
  columns,
  labels
}: {
  columns: DataColumns;
  labels: readonly string[];
}): React.JSX.Element {
  return (
    <div
      className="setting-data-head items-center min-h-[calc(var(--control-size-sm)+var(--space-1-5))] text-muted text-[length:var(--text-metadata)] [&>[data-heading=body]]:[grid-column:body] [&>[data-heading=end]]:[grid-column:end] [&>[data-heading=end]]:text-right"
      data-setting-columns={columns}
      data-row-head=""
    >
      {labels.map((label, index) => (
        <span key={label} data-heading={index === 0 ? "body" : "end"}>
          {label}
        </span>
      ))}
    </div>
  );
}

export function SettingsRowActions({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <span
      className="inline-flex items-center gap-[var(--row-gap-tight)] max-[32.5rem]:data-[reveal]:opacity-100 max-[32.5rem]:data-[reveal]:pointer-events-auto"
      data-reveal=""
    >
      {children}
    </span>
  );
}

export function SettingsValue({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <span className="text-ink-soft text-[length:var(--text-label)] tabular-nums whitespace-nowrap">
      {children}
    </span>
  );
}
