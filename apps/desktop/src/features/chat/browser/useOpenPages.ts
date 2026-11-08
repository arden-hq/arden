import { type OpenPages, openPages } from "@/domain/browser/openPages";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useMemo } from "react";

export function useOpenPages(sessionId: string | null): OpenPages | undefined {
  const state = useBrowserState();
  const engaged = useRunEngaged("browser");
  return useMemo(
    () => (state.active_session_ref === sessionId ? openPages(state.tabs, engaged) : undefined),
    [state, sessionId, engaged]
  );
}
