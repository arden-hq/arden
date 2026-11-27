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
    <div className="relative grid grid-cols-[minmax(0,1fr)] gap-px" data-memory-tree>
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
    <div
      className="rail-tree__children [--rail-tree-lead:calc(var(--rail-lead-inset)+var(--rail-depth,0)*var(--rail-tree-step))] relative grid grid-cols-[minmax(0,1fr)] gap-px before:content-[''] before:absolute before:top-0.5 before:bottom-0.5 before:left-[calc(var(--rail-tree-lead)+var(--rail-lead-size)/2-0.5px)] before:border-l before:border-line"
      style={withCssVars({ "--rail-depth": depth })}
    >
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
  return <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5">{children}</div>;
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
      <span className="truncate text-ink [font:var(--weight-regular)_var(--text-body)/normal_var(--sans)]">
        {label}
      </span>
      <span className="text-whisper text-[length:var(--text-metadata)] tabular-nums">{date}</span>
      {preview ? (
        <span className="col-span-full line-clamp-2 text-whisper text-[length:var(--text-metadata)] leading-[var(--leading-body)] [overflow-wrap:anywhere]">
          {preview}
        </span>
      ) : null}
    </ListRow>
  );
}
