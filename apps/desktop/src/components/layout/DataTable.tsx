import {
  createContext,
  use,
  useCallback,
  useState,
  type ReactElement,
  type ReactNode
} from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { PressTarget } from "@/components/ui/PressTarget";
import "./data-table.css";

const ColumnsContext = createContext(1);

const DATA_COLUMN_KIND = { text: "text", number: "number", action: "action" } as const;
type DataColumnKind = (typeof DATA_COLUMN_KIND)[keyof typeof DATA_COLUMN_KIND];

interface DataColumn {
  readonly label: string;
  readonly kind: DataColumnKind;
}

const DATA_CELL_KIND = {
  text: "text",
  number: "number",
  share: "share",
  detail: "detail",
  action: "action"
} as const;
type DataCellKind = (typeof DATA_CELL_KIND)[keyof typeof DATA_CELL_KIND];

const REVEAL: ScrollIntoViewOptions & { container: "nearest" } = {
  block: "nearest",
  inline: "nearest",
  container: "nearest"
};

export function DataTable({
  label,
  head,
  columns,
  ruled = false,
  stale = false,
  children
}: {
  label: string;
  head?: readonly string[];
  columns?: readonly DataColumn[];
  ruled?: boolean;
  stale?: boolean;
  children: ReactNode;
}): ReactElement {
  const cells: readonly DataColumn[] =
    columns ??
    (head ?? []).map((name, index) => ({
      label: name,
      kind: index === 0 ? DATA_COLUMN_KIND.text : DATA_COLUMN_KIND.number
    }));
  const table = (
    <table
      className="data-table"
      aria-label={label}
      data-ruled={ruled || undefined}
      data-stale={stale || undefined}
    >
      <thead>
        <tr>
          {cells.map((column, index) => (
            <th
              key={`${column.label}-${index}`}
              data-number={column.kind === DATA_COLUMN_KIND.number || undefined}
              data-action={column.kind === DATA_COLUMN_KIND.action || undefined}
            >
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <ColumnsContext value={cells.length - 1}>{children}</ColumnsContext>
      </tbody>
    </table>
  );
  return ruled ? <RuledScroll>{table}</RuledScroll> : table;
}

function RuledScroll({ children }: { children: ReactNode }): ReactElement {
  const [focused, setFocused] = useState<HTMLElement>();
  const protect = useCallback(() => focused, [focused]);
  return (
    <EdgeScroll
      horizontal
      data-row-group=""
      protect={protect}
      onFocus={(event) => {
        setFocused(event.target);
        (event.target.closest("td, th") ?? event.target).scrollIntoView(REVEAL);
      }}
      onBlur={() => setFocused(undefined)}
    >
      {children}
    </EdgeScroll>
  );
}

export function DataRow({
  label,
  values,
  note,
  total = false
}: {
  label: string;
  values?: readonly string[];
  note?: string;
  total?: boolean;
}): ReactElement {
  const columns = use(ColumnsContext);
  return (
    <tr data-total={total || undefined}>
      <td>{label}</td>
      {note === undefined ? (
        (values ?? []).map((value, index) => (
          <td key={index} data-number>
            {value}
          </td>
        ))
      ) : (
        <td data-number colSpan={columns}>
          {note}
        </td>
      )}
    </tr>
  );
}

export function DataLine({
  label,
  pressed,
  onPress,
  children
}: {
  label?: string;
  pressed?: boolean;
  onPress?: () => void;
  children: ReactNode;
}): ReactElement {
  if (onPress === undefined) return <tr>{children}</tr>;
  return (
    <PressTarget as="tr" aria-label={label} pressed={pressed === true} onPress={onPress}>
      {children}
    </PressTarget>
  );
}

export function DataCell({
  kind = DATA_CELL_KIND.text,
  span,
  children
}: {
  kind?: DataCellKind;
  span?: number;
  children?: ReactNode;
}): ReactElement {
  return (
    <td data-cell={kind} colSpan={span}>
      {children}
    </td>
  );
}
