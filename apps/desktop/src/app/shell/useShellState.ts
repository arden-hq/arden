import { WORKSPACE_PANEL } from "@/stores/workspace";
import type { Route } from "@/lib/shell/route";
import { useMirror } from "@/lib/react/useMirror";
import { recordCurrentDestination } from "@/actions/navigation";
import { useRoute } from "@/app/useRoute";
import { useBrowserShell } from "@/app/shell/useBrowserShell";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useShellShortcuts } from "@/app/shell/useShellShortcuts";
import { useSidebarState } from "@/app/shell/useSidebarState";
import {
  BROWSER_PANE_FULL_BLEED_QUERY,
  COMPACT_SHELL_QUERY,
  workspaceOwnsRail
} from "@/lib/shell/shellOwnership";
import { useStore } from "@/stores";

export type UseShellStateResult = {
  route: Route;
  compact: boolean;
  ownsRail: boolean;
  sidebar: {
    collapsed: boolean;
    narrowWindow: boolean;
    drawerSettled: boolean;
    setDrawerSettled: React.Dispatch<React.SetStateAction<boolean>>;
    toggle: () => void;
  };
  browser: {
    state: BrowserState;
    hidden: boolean;
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
    available: boolean;
    active: boolean;
    turnEngaged: boolean;
  };
  browserFullBleed: boolean;
};

export function useShellState(): UseShellStateResult {
  const route = useRoute();
  const settingsOpen = useStore((s) => s.workspace?.panel === WORKSPACE_PANEL.settings);
  const currentSessionId = route.sessionId;
  const compact = useMediaQuery(COMPACT_SHELL_QUERY);
  const sidebar = useSidebarState({
    workspace: route.workspace
  });
  const browser = useBrowserShell({
    workspace: route.workspace,
    spaceKey: route.spaceKey,
    settingsOpen
  });
  const ownsRail = workspaceOwnsRail(route.workspace);

  const browserFullBleed = useMediaQuery(BROWSER_PANE_FULL_BLEED_QUERY);
  const setShellLayout = useStore((s) => s.setShellLayout);
  useMirror(compact, (narrow) => setShellLayout({ compact: narrow, workspace: route.workspace }), {
    restartOn: [setShellLayout, route.workspace]
  });

  const panelCurrent = useStore((s) =>
    s.workspace && "current" in s.workspace ? s.workspace.current : null
  );
  useMirror(route.key, recordCurrentDestination, { restartOn: [currentSessionId, panelCurrent] });

  useShellShortcuts({ routeOwnsRail: ownsRail, toggleSidebarCollapsed: sidebar.toggle });

  return {
    route,
    compact,
    ownsRail,
    sidebar,
    browser,
    browserFullBleed
  };
}

export type ShellState = ReturnType<typeof useShellState>;
