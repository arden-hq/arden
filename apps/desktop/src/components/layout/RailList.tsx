import type { ReactNode, Ref } from "react";
import { ROW_LIST } from "@/components/ui/ListRow";
import "./rail-list.css";

type RailListProps = {
  children: ReactNode;
  kind?: "rows" | "sections";
  fill?: boolean;
  "data-over"?: boolean | undefined;
  "data-tour"?: string | undefined;
};

export function RailList(
  props: RailListProps & { as: "nav"; label: string; ref?: Ref<HTMLElement> }
): ReactNode;
export function RailList(props: RailListProps & { as?: "div"; label?: string }): ReactNode;
export function RailList({
  as = "div",
  label,
  kind = "rows",
  fill = false,
  ref,
  children,
  ...data
}: RailListProps & { as?: RailListAs; label?: string; ref?: Ref<HTMLElement> }): ReactNode {
  const shared = {
    className: `rail-list ${ROW_LIST}`,
    "data-kind": kind,
    "data-fill": fill || undefined,
    ...data
  };
  return as === RAIL_LIST_AS.nav ? (
    <nav {...shared} ref={ref} aria-label={label}>
      {children}
    </nav>
  ) : (
    <div {...shared} role={label === undefined ? undefined : "region"} aria-label={label}>
      {children}
    </div>
  );
}

const RAIL_LIST_AS = { nav: "nav", div: "div" } as const;
type RailListAs = (typeof RAIL_LIST_AS)[keyof typeof RAIL_LIST_AS];
