import type { ReactNode } from "react";
import { ListRow, type ListRowProps } from "@/components/ui/ListRow";
import { withCssVars } from "@/lib/dom/cssVars";
import "./rail-list.css";

type TreeRowProps = Omit<
  ListRowProps,
  "as" | "style" | "className" | "children" | "lead" | "label"
> & {
  depth: number;
  kind: TreeRowPropsKind;
  mark?: ReactNode;
  children: ReactNode;
};

const TREE_ROW_PROPS_KIND = {
  page: "page",
  folder: "folder",
  overview: "overview",
  more: "more"
} as const;
type TreeRowPropsKind = (typeof TREE_ROW_PROPS_KIND)[keyof typeof TREE_ROW_PROPS_KIND];

export function RailTree({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="rail-tree" data-memory-tree>
      {children}
    </div>
  );
}

export function RailTreeChildren({
  depth,
  children
}: {
  depth: number;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="rail-tree__children" style={withCssVars({ "--rail-depth": depth })}>
      {children}
    </div>
  );
}

export function RailTreeRow({ depth, kind, mark, children, ...props }: TreeRowProps): ReactNode {
  return (
    <ListRow
      {...props}
      as="button"
      className={`rail-tree__row memory-row memory-row--${kind}${kind === TREE_ROW_PROPS_KIND.overview ? " memory-row--page" : ""}`}
      style={withCssVars({ "--rail-depth": depth })}
      lead={mark ?? <span aria-hidden />}
      label={children}
    />
  );
}

export function RailNotes({ children }: { children: ReactNode }): ReactNode {
  return <div className="rail-notes">{children}</div>;
}

export function RailNoteRow({
  label,
  date,
  preview,
  ...props
}: Omit<ListRowProps, "as" | "className" | "style" | "children"> & {
  date: ReactNode;
  preview: ReactNode;
}): ReactNode {
  return (
    <ListRow {...props} as="button" className="rail-note memory-note">
      <span className="memory-note__title">{label}</span>
      <span className="memory-note__date">{date}</span>
      {preview ? <span className="memory-note__preview">{preview}</span> : null}
    </ListRow>
  );
}
