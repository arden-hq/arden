import type { ReactElement, ReactNode } from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ROW_LIST, ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import "./process-table.css";

export function ProcessTable({
  head,
  toolbar,
  status,
  columns,
  grouped,
  footer,
  children
}: {
  head: ReactNode;
  toolbar: ReactNode;
  status?: ReactNode;
  columns: ReactNode;
  grouped: boolean;
  footer: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="process-table">
      {head}
      <div className="process-table__toolbar">{toolbar}</div>
      {status !== undefined && <div className="process-table__status">{status}</div>}
      <div className="process-table__columns">{columns}</div>
      <EdgeScroll className={`process-table__scroll ${grouped ? ROW_LIST_HAIRLINES : ROW_LIST}`}>
        {children}
      </EdgeScroll>
      <footer className="process-table__footer">{footer}</footer>
    </section>
  );
}

export function ProcessRowGroup({
  child,
  children
}: {
  child: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="process-row-group" data-process-child={child ? "" : undefined}>
      {children}
    </div>
  );
}
