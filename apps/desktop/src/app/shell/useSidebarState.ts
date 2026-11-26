import { useCallback, useState } from "react";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import {
  resolveSidebarCollapsed,
  SIDEBAR_AUTO_COLLAPSE_QUERY,
  type ShellWorkspace
} from "@/lib/shell/shellOwnership";
import { useStore } from "@/stores";
import { useMediaQuery } from "@/hooks/useMediaQuery";

export type UseSidebarStateResult = {
  collapsed: boolean;
  narrowWindow: boolean;
  drawerSettled: boolean;
  setDrawerSettled: React.Dispatch<React.SetStateAction<boolean>>;
  toggle: () => void;
};

export function useSidebarState({
  workspace
}: {
  readonly workspace: ShellWorkspace;
}): UseSidebarStateResult {
  const sidebarHidden = useStore((s) => s.prefs.sidebarHidden);
  const setPref = useStore((s) => s.setPref);
  const narrowWindow = useMediaQuery(SIDEBAR_AUTO_COLLAPSE_QUERY);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const narrowChanged = useDepsChanged([narrowWindow]);
  if (narrowChanged && narrowWindow && narrowExpanded) setNarrowExpanded(false);
  const collapsed = resolveSidebarCollapsed(
    { narrow: narrowWindow, workspace },
    { sidebarHidden },
    narrowExpanded
  );
  const [drawerSettled, setDrawerSettled] = useState(collapsed);
  const toggle = useCallback(() => {
    if (!collapsed) {
      setPref("sidebarHidden", true);
      return;
    }
    setPref("sidebarHidden", false);
    if (narrowWindow) setNarrowExpanded(true);
  }, [narrowWindow, setPref, collapsed]);

  return {
    collapsed,
    narrowWindow,
    drawerSettled,
    setDrawerSettled,
    toggle
  };
}
