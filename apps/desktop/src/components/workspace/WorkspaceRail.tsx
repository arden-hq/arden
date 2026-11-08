import "@/components/layout/rail-list.css";
import type { ReactNode } from "react";
import { ROW_LIST } from "@/components/ui/ListRow";
import { CORNER } from "@/components/layout/corners";

function classes(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ");
}

export function WorkspaceRail({
  children,
  label = "Workspace sidebar",
  presentation = "docked"
}: {
  children: ReactNode;
  label?: string;
  presentation?: "docked" | "flyout";
}) {
  return (
    <aside
      {...CORNER[presentation === "flyout" ? "menu" : "edge"]}
      className={classes("workspace-rail", ROW_LIST)}
      data-presentation={presentation}
      aria-label={label}
    >
      {children}
    </aside>
  );
}

export function WorkspaceRailStatus({
  children,
  tone = "neutral",
  className
}: {
  children: ReactNode;
  tone?: "neutral" | "live" | "warning" | "danger";
  className?: string;
}) {
  return (
    <span
      className={classes("workspace-rail__status", className)}
      data-tone={tone === "neutral" ? undefined : tone}
    >
      {children}
    </span>
  );
}

export function WorkspaceRailFooter({ children, label }: { children: ReactNode; label: string }) {
  return (
    <nav className="workspace-rail__footer" aria-label={label}>
      {children}
    </nav>
  );
}
