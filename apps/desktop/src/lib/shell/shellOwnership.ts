import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import type { Prefs, SidebarDock } from "@/stores/pref-types";
import type { RoutePanel } from "@/stores/workspace";

export const COMPACT_SHELL_QUERY = "(max-width: 46.25rem)";

export const BROWSER_PANE_FULL_BLEED_QUERY = "(max-width: 55rem)";

export const SHELL_WORKSPACE = {
  space: "space",
  chat: "chat",
  home: "home"
} as const;

export type ShellWorkspace = (typeof SHELL_WORKSPACE)[keyof typeof SHELL_WORKSPACE] | RoutePanel;

export function workspaceOwnsRail(workspace: ShellWorkspace): boolean {
  if (
    workspace === SHELL_WORKSPACE.home ||
    workspace === SHELL_WORKSPACE.chat ||
    workspace === SHELL_WORKSPACE.space
  )
    return false;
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

const SIDEBAR_CARD_TOP_MIN = 48;
const SIDEBAR_CARD_EDGE = 8;

export function snapSidebarDock(
  card: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  view: { readonly width: number; readonly height: number }
): SidebarDock {
  return {
    side: card.left + card.width / 2 > view.width / 2 ? "right" : "left",
    y: clampSidebarDockY(card.top, card.height, view.height)
  };
}

export function clampSidebarDockY(y: number, cardHeight: number, viewHeight: number): number {
  return Math.round(
    Math.max(SIDEBAR_CARD_TOP_MIN, Math.min(y, viewHeight - cardHeight - SIDEBAR_CARD_EDGE))
  );
}

export function toggledSidebarPrefs(prefs: Prefs): Prefs {
  return { ...prefs, sidebarHidden: !prefs.sidebarHidden };
}
