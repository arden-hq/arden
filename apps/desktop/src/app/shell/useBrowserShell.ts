import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { useMemo, useRef } from "react";
import { create } from "zustand";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { showNotice } from "@/lib/toast/toast";
import { fetchBrowserScope } from "@/api/browser-scope";
import type { BrowserScopeInput } from "@arden-hq/protocol/browser-scope";
import { useRoute } from "@/app/useRoute";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useTrackRunEngagement } from "@/hooks/useRunEngagement";
import { browserBridge } from "@/lib/desktop/bridge";
import type { ShellWorkspace } from "@/lib/shell/shellOwnership";
import { useStore } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";

export type UseBrowserShellResult = {
  hidden: boolean;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  available: boolean;
  active: boolean;
};

const useReadyScope = create<{ readonly scope: string | undefined }>(() => ({
  scope: undefined
}));

const markReady = (scope: string | undefined): void => useReadyScope.setState({ scope });

function useBrowserScope(
  workspace: ShellWorkspace,
  spaceKey: string | null
): {
  readonly input: BrowserScopeInput | null;
  readonly scope: string;
  readonly connected: boolean;
} {
  const currentSessionId = useStore((s) => s.currentSessionId);
  const fallbackSpaceId = useStore((s) => s.pendingNewChatSpaceId ?? selectMainSpaceId(s));
  const connected = useStore((s) => s.connected);
  const input = useMemo(
    () => browserScopeInput(currentSessionId, workspace, spaceKey, fallbackSpaceId),
    [currentSessionId, workspace, spaceKey, fallbackSpaceId]
  );
  return { input, scope: JSON.stringify([input, connected]), connected };
}

export function useBrowserShell({
  workspace,
  spaceKey,
  settingsOpen
}: {
  readonly workspace: ShellWorkspace;
  readonly spaceKey: string | null;
  readonly settingsOpen: boolean;
}): UseBrowserShellResult {
  const { scope, connected } = useBrowserScope(workspace, spaceKey);
  const ready = useReadyScope((s) => s.scope === scope);
  const hasTabs = useBrowserState((state) => state.available && state.tabs.length > 0);
  const hidden = useStore((s) => s.browserPaneHidden);
  const expanded = useStore((s) => s.browserPaneExpanded);
  const setExpanded = useStore((s) => s.setBrowserPaneExpanded);

  const chatSurfaceActive = workspace === "chat" || workspace === "space";
  const available =
    connected && ready && (chatSurfaceActive || workspace === "home") && !settingsOpen && hasTabs;
  return {
    hidden,
    expanded,
    setExpanded,
    available,
    active: available && !hidden
  };
}

export function BrowserScopeSync(): null {
  const route = useRoute();
  const { input, scope, connected } = useBrowserScope(route.workspace, route.spaceKey);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const sessions = useStore((s) => s.sessions);
  const backgroundAgents = useStore((s) => s.backgroundAgents.rows);
  const membership = useMemo(
    () =>
      JSON.stringify([
        sessions
          .map((row) => [row.session_id, spaceIdOf(row.space)])
          .sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")),
        Object.values(backgroundAgents)
          .map((row) => [row.childSessionId, row.spaceId])
          .sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""))
      ]),
    [sessions, backgroundAgents]
  );
  const tabs = useBrowserState((state) => state.tabs);
  const activeSessionRef = useBrowserState((state) => state.active_session_ref);
  const browserMarks = useMemo(
    () =>
      new Map(
        tabs
          .filter((tab) => tab.ownership === "agent" && tab.agent_activity_sequence > 0)
          .map((tab) => [tab.tab_ref, tab.agent_activity_sequence])
      ),
    [tabs]
  );
  const activeBrowserTabs = useMemo(
    () =>
      tabs.filter((tab) => tab.ownership === "agent" && tab.agent_active).map((tab) => tab.tab_ref),
    [tabs]
  );
  useTrackRunEngagement("browser", {
    sessionId: activeSessionRef,
    marks: browserMarks,
    active: activeBrowserTabs,
    newSessionIsUse: false
  });

  const requestedScope = useRef<string | undefined>(undefined);
  useAsyncWork(
    (signal) => {
      const browser = browserBridge();
      const scoped = connected ? input : null;
      const refresh = async (): Promise<void> => {
        if (signal.aborted) return;
        const reset = !connected || requestedScope.current !== scope;
        try {
          if (reset) {
            requestedScope.current = scope;
            markReady(undefined);
            await browser.setContext(null);
          }
          if (scoped === null) return;
          if (signal.aborted) return;
          const snapshot = await fetchBrowserScope(scoped, signal);
          if (signal.aborted) return;
          await browser.setContext({ sessionId: currentSessionId, snapshot });
          if (!signal.aborted) markReady(scope);
        } catch {
          if (!signal.aborted) {
            markReady(undefined);
            await browser.setContext(null);
            if (signal.aborted) return;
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
      return refresh();
    },
    [currentSessionId, input, scope, membership, connected]
  );
  return null;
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
