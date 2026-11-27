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
    className: `relative flex min-w-0 flex-col ${kind === "sections" ? "gap-4" : "gap-[var(--list-gap)]"} ${
      fill ? "min-h-full pb-2" : ""
    } ${ROW_LIST}`,
    "data-kind": kind,
    "data-fill": fill || undefined,
    ...data
  };
  return as === "nav" ? (
    <nav {...shared} ref={ref} aria-label={label}>
      {children}
    </nav>
  ) : (
    <div {...shared} role={label === undefined ? undefined : "region"} aria-label={label}>
      {children}
    </div>
  );
}

type RailListAs = "nav" | "div";
