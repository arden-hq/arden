import {
  createContext,
  use,
  useCallback,
  useState,
  type ReactElement,
  type ReactNode
} from "react";
import clsx from "clsx";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { PressTarget } from "@/components/ui/PressTarget";

const ColumnsContext = createContext(1);

type DataColumnKind = "text" | "number" | "action";

interface DataColumn {
  readonly label: string;
  readonly kind: DataColumnKind;
}

type DataCellKind = "text" | "number" | "share" | "detail" | "action";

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
      kind: index === 0 ? "text" : "number"
    }));
  const table = (
    <table
      className={clsx(
        "w-full border-collapse [&_th]:text-ink-soft [&_th]:[font-weight:inherit] [&_th]:text-left [&_th]:py-0.5 [&_th]:px-0 [&_th]:whitespace-nowrap [&_td]:py-0.5 [&_td]:px-0 [&_td]:whitespace-nowrap [&_[data-number]]:text-right [&_[data-number]]:tabular-nums [&_tr[data-total]_td]:border-t [&_tr[data-total]_td]:border-[color:var(--edge)]",
        ruled &&
          '[&_th]:py-2 [&_th]:px-4 [&_th]:text-muted [&_th]:text-metadata [&_th]:font-normal [&_th]:text-left [&_th]:whitespace-normal [&_th]:shadow-[inset_0_-1px_0_var(--line)] [&_td]:py-2 [&_td]:px-4 [&_td]:text-label [&_td]:text-left [&_td]:whitespace-normal [&_td]:shadow-[inset_0_-1px_0_var(--line)] [&_tr:last-child_td]:shadow-none [&_:is(th,td)[data-number]]:text-right [&_:is(th,td)[data-number]]:whitespace-nowrap [&_:is(th,td)[data-number]]:tabular-nums [&_td[data-cell="number"]]:text-right [&_td[data-cell="number"]]:whitespace-nowrap [&_td[data-cell="number"]]:tabular-nums [&_td[data-cell="number"]]:text-ink-soft [&_td[data-cell="share"]]:text-right [&_td[data-cell="share"]]:whitespace-nowrap [&_td[data-cell="share"]]:tabular-nums [&_td[data-cell="share"]]:text-muted [&_td[data-cell="detail"]]:text-muted [&_th[data-action]]:w-[1%] [&_th[data-action]]:text-right [&_th[data-action]]:whitespace-nowrap [&_td[data-cell="action"]]:w-[1%] [&_td[data-cell="action"]]:text-right [&_td[data-cell="action"]]:whitespace-nowrap [&_tr[role="button"]]:cursor-default [&_tr[aria-pressed="true"]_td]:bg-fill-selected',
        stale && '[&_td[data-cell="number"]]:opacity-45 [&_td[data-cell="share"]]:opacity-45'
      )}
      aria-label={label}
      data-ruled={ruled || undefined}
      data-stale={stale || undefined}
    >
      <thead>
        <tr>
          {cells.map((column, index) => (
            <th
              key={`${column.label}-${index}`}
              data-number={column.kind === "number" || undefined}
              data-action={column.kind === "action" || undefined}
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
  kind = "text",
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
