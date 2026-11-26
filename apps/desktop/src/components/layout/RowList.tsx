import "@/components/layout/row-list.css";
import type { ReactElement, ReactNode } from "react";
import { withCssVars } from "@/lib/dom/cssVars";
import { ROW_LIST, ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { LIST_ROW_PROPS_SIZING, type ListRowPropsSizing } from "@/components/ui/ListRowValues";

export interface RowListColumn {
  readonly slot: "lead" | `before-${number}` | "body" | "cell" | "meta" | "end";
  readonly size: ListRowPropsSizing;
  readonly narrow?: RowListColumnNarrow;
}

const ROW_LIST_COLUMN_NARROW = { hide: "hide" } as const;
type RowListColumnNarrow = (typeof ROW_LIST_COLUMN_NARROW)[keyof typeof ROW_LIST_COLUMN_NARROW];

export function RowList({
  columns,
  rowSize = "regular",
  ruled = false,
  profile,
  children
}: {
  columns: readonly RowListColumn[];
  rowSize?: "regular" | "comfortable";
  ruled?: boolean;
  profile?: "history";
  children: ReactNode;
}): ReactElement {
  const tracks = (visible: readonly RowListColumn[]) =>
    [
      "var(--row-list-pad)",
      visible
        .map(
          ({ slot, size }) =>
            `[${slot}] ${size === LIST_ROW_PROPS_SIZING.fill ? "minmax(0, 1fr)" : "max-content"}`
        )
        .join(" var(--row-column-gap-sm) "),
      "var(--row-list-pad)"
    ].join(" ");
  return (
    <div
      className={`${ruled ? ROW_LIST_HAIRLINES : ROW_LIST} row-list--columns`}
      data-row-group=""
      data-row-size={rowSize}
      data-row-profile={profile}
      style={withCssVars({
        "--row-list-columns": tracks(columns),
        "--row-list-narrow-columns": tracks(
          columns.filter((column) => column.narrow !== ROW_LIST_COLUMN_NARROW.hide)
        ),
        ...Object.fromEntries(
          columns.map(({ slot, narrow }) => [
            `--row-list-${slot}-narrow-display`,
            narrow === ROW_LIST_COLUMN_NARROW.hide ? "none" : "initial"
          ])
        )
      })}
    >
      {children}
    </div>
  );
}
