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

type TreeRowPropsKind = "page" | "folder" | "overview" | "more";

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
      className={`rail-tree__row rail-tree__row--${kind}${kind === "overview" ? " rail-tree__row--page" : ""}`}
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
    <ListRow {...props} as="button" className="rail-note">
      <span className="rail-note__title">{label}</span>
      <span className="rail-note__date">{date}</span>
      {preview ? <span className="rail-note__preview">{preview}</span> : null}
    </ListRow>
  );
}
