import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import type { Prefs } from "@/stores/pref-types";
import type { RoutePanel } from "@/stores/workspace";

export const COMPACT_SHELL_QUERY = "(max-width: 46.25rem)";

export const BROWSER_PANE_FULL_BLEED_QUERY = "(max-width: 55rem)";

export type ShellWorkspace = "space" | "chat" | "home" | RoutePanel;

export function workspaceOwnsRail(workspace: ShellWorkspace): boolean {
  if (workspace === "home" || workspace === "chat" || workspace === "space") return false;
  return WORKSPACE_ROUTES[workspace].ownsRail;
}

export interface ShellLayout {
  compact: boolean;
  workspace: ShellWorkspace;
}

export const DEFAULT_SHELL_LAYOUT: ShellLayout = {
  compact: false,
  workspace: "home"
};

export const SIDEBAR_AUTO_COLLAPSE_QUERY = "(max-width: 55rem)";

export function resolveSidebarCollapsed(
  layout: { readonly narrow: boolean; readonly workspace: ShellWorkspace },
  prefs: Pick<Prefs, "sidebarHidden">,
  narrowExpanded: boolean
): boolean {
  if (workspaceOwnsRail(layout.workspace)) return true;
  return prefs.sidebarHidden || (layout.narrow && !narrowExpanded);
}

export function toggledSidebarPrefs(prefs: Prefs): Prefs {
  return { ...prefs, sidebarHidden: !prefs.sidebarHidden };
}
