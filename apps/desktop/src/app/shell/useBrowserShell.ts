import { useEffect, useMemo, useRef, useState } from "react";
import { showNotice } from "@/lib/toast/toast";
import { fetchBrowserScope } from "@/api/browser-scope";
import type { BrowserScopeInput } from "@arden-hq/protocol/browser-scope";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useRunEngaged, useTrackRunEngagement } from "@/hooks/useRunEngagement";
import { browserBridge } from "@/lib/desktop/bridge";
import type { ShellWorkspace } from "@/lib/shell/shellOwnership";
import { useStore } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";

export function useBrowserShell({
  workspace,
  spaceKey,
  settingsOpen
}: {
  readonly workspace: ShellWorkspace;
  readonly spaceKey: string | null;
  readonly settingsOpen: boolean;
}) {
  const currentSessionId = useStore((s) => s.currentSessionId);
  const fallbackSpaceId = useStore((s) => s.pendingNewChatSpaceId ?? selectMainSpaceId(s));
  const connected = useStore((s) => s.connected);
  const membership = useStore((s) =>
    JSON.stringify([
      s.sessions
        .map((row) => [row.session_id, row.space_id])
        .sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")),
      Object.values(s.backgroundAgents.rows)
        .map((row) => [row.childSessionId, row.spaceId])
        .sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""))
    ])
  );
  const state = useBrowserState();
  const hidden = useStore((s) => s.browserPaneHidden);
  const expanded = useStore((s) => s.browserPaneExpanded);
  const setExpanded = useStore((s) => s.setBrowserPaneExpanded);
  const marks = useMemo(
    () =>
      new Map(
        state.tabs
          .filter((tab) => tab.agent_activity_sequence > 0)
          .map((tab) => [tab.tab_ref, tab.agent_activity_sequence])
      ),
    [state.tabs]
  );
  const driving = useMemo(
    () => state.tabs.filter((tab) => tab.agent_active).map((tab) => tab.tab_ref),
    [state.tabs]
  );
  useTrackRunEngagement("browser", {
    sessionId: state.active_session_ref,
    marks,
    active: driving,
    newSessionIsUse: false
  });
  const engaged = useRunEngaged("browser");

  const input = useMemo(
    () => browserScopeInput(currentSessionId, workspace, spaceKey, fallbackSpaceId),
    [currentSessionId, workspace, spaceKey, fallbackSpaceId]
  );
  const scopeKey = JSON.stringify(input);
  const [scope, setScope] = useState({ key: scopeKey, connected, generation: 0 });
  if (scope.key !== scopeKey || scope.connected !== connected) {
    setScope({ key: scopeKey, connected, generation: scope.generation + 1 });
  }
  const requestedScope = useRef<number | undefined>(undefined);
  const [readyScope, setReadyScope] = useState<number>();

  useEffect(() => {
    const controller = new AbortController();
    const browser = browserBridge();
    const scoped = connected ? input : null;
    const refresh = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      const reset = !connected || requestedScope.current !== scope.generation;
      try {
        if (reset) {
          requestedScope.current = scope.generation;
          await browser.setContext(null);
        }
        if (scoped === null) return;
        if (controller.signal.aborted) return;
        const snapshot = await fetchBrowserScope(scoped, controller.signal);
        if (controller.signal.aborted) return;
        await browser.setContext({ sessionId: currentSessionId, snapshot });
        if (!controller.signal.aborted) setReadyScope(scope.generation);
      } catch {
        if (!controller.signal.aborted) {
          setReadyScope(undefined);
          await browser.setContext(null);
          if (controller.signal.aborted) return;
          showNotice({
            title: "Couldn’t open browser tabs",
            action: {
              label: "Retry",
              onClick: () => {
                void refresh();
              }
            }
          });
        }
      }
    };
    void refresh();
    return () => controller.abort();
  }, [currentSessionId, input, scope.generation, membership, connected]);

  const chatSurfaceActive = workspace === "chat" || workspace === "space";
  const available =
    connected &&
    readyScope === scope.generation &&
    (chatSurfaceActive || workspace === "home") &&
    !settingsOpen &&
    state.available &&
    state.tabs.length > 0;
  return {
    state,
    hidden,
    expanded,
    setExpanded,
    available,
    active: available && !hidden,
    turnEngaged: engaged.size > 0
  };
}

export function browserScopeInput(
  sessionId: string | null,
  workspace: ShellWorkspace,
  spaceKey: string | null,
  fallbackSpaceId: string | null
): BrowserScopeInput | null {
  if (sessionId !== null) return { kind: "session", sessionId };
  const spaceId = workspace === "space" && spaceKey !== null ? spaceKey : fallbackSpaceId;
  return spaceId === null ? null : { kind: "space", spaceId };
}
