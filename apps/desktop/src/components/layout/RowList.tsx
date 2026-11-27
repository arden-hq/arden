import "@/components/layout/row-list.css";
import type { ReactElement, ReactNode } from "react";
import { withCssVars } from "@/lib/dom/cssVars";
import { ROW_LIST, ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import type { ListRowPropsSizing } from "@/components/ui/ListRow";

export interface RowListColumn {
  readonly slot: "lead" | `before-${number}` | "body" | "cell" | "meta" | "end";
  readonly size: ListRowPropsSizing;
  readonly narrow?: RowListColumnNarrow;
}

type RowListColumnNarrow = "hide";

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
        .map(({ slot, size }) => `[${slot}] ${size === "fill" ? "minmax(0, 1fr)" : "max-content"}`)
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
        "--row-list-narrow-columns": tracks(columns.filter((column) => column.narrow !== "hide")),
        ...Object.fromEntries(
          columns.map(({ slot, narrow }) => [
            `--row-list-${slot}-narrow-display`,
            narrow === "hide" ? "none" : "initial"
          ])
        )
      })}
    >
      {children}
    </div>
  );
}
