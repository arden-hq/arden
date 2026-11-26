import "@/components/layout/rail-list.css";
import type { ReactNode } from "react";
import { ROW_LIST } from "@/components/ui/ListRow";
import { CORNER } from "@/components/layout/corners";

function classes(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ");
}

export function WorkspaceRail({
  children,
  label = "Workspace sidebar"
}: {
  children: ReactNode;
  label?: string;
}): React.JSX.Element {
  return (
    <aside {...CORNER.edge} className={classes("workspace-rail", ROW_LIST)} aria-label={label}>
      {children}
    </aside>
  );
}

export function WorkspaceRailFooter({
  children,
  label
}: {
  children: ReactNode;
  label: string;
}): React.JSX.Element {
  return (
    <nav className="workspace-rail__footer" aria-label={label}>
      {children}
    </nav>
  );
}
