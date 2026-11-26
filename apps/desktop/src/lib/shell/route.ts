import type { ShellWorkspace } from "@/lib/shell/shellOwnership";
import type { RoutePanel, WorkspacePanel } from "@/stores/workspace";
import { WORKSPACE_PANEL } from "@/stores/workspace";
import { SHELL_WORKSPACE } from "@/lib/shell/shellOwnership";

export interface Route {
  readonly workspace: ShellWorkspace;
  readonly key: string;
  readonly panel: RoutePanel | null;
  readonly spaceKey: string | null;
  readonly sessionId: string | null;
  readonly newChat: boolean;
}

interface RouteSource {
  readonly currentSessionId: string | null;
  readonly newChatOpen: boolean;
  readonly workspace: { readonly panel: WorkspacePanel } | null;
  readonly spaces: { readonly openSpaceKey: string | null };
}

export function selectRoute(state: RouteSource): Route {
  const { currentSessionId: sessionId, newChatOpen: newChat } = state;
  const spaceKey = state.spaces.openSpaceKey;
  const open = state.workspace?.panel ?? null;
  const panel = open === WORKSPACE_PANEL.settings ? null : open;
  const page = sessionId === null && !newChat ? "home" : "chat";
  const workspace: ShellWorkspace = panel ?? (spaceKey ? "space" : page);
  const key = spaceKey && workspace === SHELL_WORKSPACE.space ? `space:${spaceKey}` : workspace;
  return { workspace, key, panel, spaceKey, sessionId, newChat };
}
