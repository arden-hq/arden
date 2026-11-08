import { useEffect } from "react";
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

export function useShellState() {
  const route = useRoute();
  const settingsOpen = useStore((s) => s.workspace?.panel === "settings");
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
  useEffect(() => {
    setShellLayout({ compact, workspace: route.workspace });
  }, [compact, setShellLayout, route.workspace]);

  const panelCurrent = useStore((s) =>
    s.workspace && "current" in s.workspace ? s.workspace.current : null
  );
  useEffect(() => {
    recordCurrentDestination();
  }, [route.key, currentSessionId, panelCurrent]);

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
