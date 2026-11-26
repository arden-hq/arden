import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import type { EndKind } from "@/components/ui/lineEnd";

export { SettingsRows } from "./Layout";

export function SettingRow({
  title,
  detail,
  control,
  lead,
  progress
}: {
  title: ReactNode;
  detail?: ReactNode;
  control: ReactNode;
  lead?: ReactNode;
  progress?: ReactNode;
}): React.JSX.Element {
  return (
    <ListRow
      data-settings-row="setting"
      data-lead={lead == null ? undefined : ""}
      data-progress={progress == null ? undefined : ""}
      lead={lead}
      label={title}
      detail={
        progress == null ? (
          detail
        ) : (
          <>
            <span className="setting-row__progress">{progress}</span>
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
  control,
  lead
}: {
  title: string;
  tag?: ReactNode;
  control: ReactNode;
  lead?: ReactNode;
}): React.JSX.Element {
  return (
    <ListRow
      data-settings-row="dependent"
      data-row-joined=""
      data-lead={lead == null ? undefined : ""}
      lead={lead}
      label={title}
      tag={tag == null ? undefined : <Badge variant="ghost">{tag}</Badge>}
      end={{ kind: "value", node: control }}
    />
  );
}

export function DependentSettingHint({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="setting-row-hint" data-row-joined="">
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

interface DataRowWithEnd extends DataRowBase {
  end?: ReactNode;
  endKind?: EndKind;
  onOpen?: undefined;
}

interface DataRowOpens extends DataRowBase {
  onOpen: () => void;
  end?: never;
  endKind?: never;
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
}: DataRowWithEnd | DataRowOpens): React.JSX.Element {
  const hasLead =
    columns === DATA_COLUMNS.connection ||
    columns === DATA_COLUMNS.archive ||
    columns === DATA_COLUMNS.rule;
  const hasCell = columns !== DATA_COLUMNS.skill && columns !== DATA_COLUMNS.archive;
  const keepsEnd =
    columns !== DATA_COLUMNS.model &&
    columns !== DATA_COLUMNS.place &&
    columns !== DATA_COLUMNS.tool;
  return (
    <ListRow
      as={onOpen === undefined ? "div" : "button"}
      onClick={onOpen}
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
      end={end !== undefined || keepsEnd ? { kind: endKind, node: end } : undefined}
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
    <div className="setting-data-head" data-setting-columns={columns} data-row-head="">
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
    <span className="setting-row-actions" data-reveal="">
      {children}
    </span>
  );
}

export function SettingsValue({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="settings-value">{children}</span>;
}
