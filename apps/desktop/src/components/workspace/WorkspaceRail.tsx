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
    <aside
      {...CORNER.edge}
      className={classes(
        "workspace-rail relative flex min-w-0 min-h-0 h-full flex-col overflow-hidden pt-[var(--shell-titlebar-height)] px-[var(--rail-fill-inset)] pb-[var(--row-inset)] text-ink-soft bg-[var(--panel)] [&_svg]:[stroke-width:1.25] [&_button:focus-visible]:outline-none [&_button:focus-visible]:shadow-[var(--focus-ring-inset)]",
        ROW_LIST
      )}
      aria-label={label}
    >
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
    <nav
      className="workspace-rail__footer [--row-pad-inline:var(--rail-label-inset)] flex relative flex-none flex-col items-stretch mt-auto pt-[calc(var(--row-inset)+1px)]"
      aria-label={label}
    >
      {children}
    </nav>
  );
}
