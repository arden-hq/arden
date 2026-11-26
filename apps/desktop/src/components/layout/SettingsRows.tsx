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

type DataColumns =
  | "connection"
  | "account"
  | "tool"
  | "skill"
  | "recipe"
  | "archive"
  | "file"
  | "model"
  | "place"
  | "rule";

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

/** A row that holds its own controls at its end. */
interface DataRowWithEnd extends DataRowBase {
  end?: ReactNode;
  endKind?: EndKind;
  onOpen?: undefined;
}

/** The whole row is one button that opens its item (a dialog), so it holds no other control. */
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
  const hasLead = columns === "connection" || columns === "archive" || columns === "rule";
  const hasCell = columns !== "skill" && columns !== "archive";
  const keepsEnd = columns !== "model" && columns !== "place" && columns !== "tool";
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
