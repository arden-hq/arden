import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { sessionById } from "@/stores/session-sets";
import { useCallback, useState, type ReactNode } from "react";
import type { Space, SessionListItem } from "@/api/types";
import { useStore } from "@/stores";
import { archiveSession, confirmArchiveChat } from "@/actions/session-archive";
import { exportSession, toggleSessionPin } from "@/actions/sessions";
import { moveSessionToSpace } from "@/actions/spaces/effects";
import { navigateNewChat, navigateToSession } from "@/actions/navigation";
import {
  sessionMenuEntries,
  type ContextMenuState,
  type SessionMenuHandlers
} from "@/components/domain/session-menu/SessionContextMenu";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

export function sessionMenuHandlers(
  sessionId: string,
  { rename }: { rename: () => void }
): SessionMenuHandlers {
  const fail = (id: string, title: string, action: string, refused?: string) => (error: unknown) =>
    showToast({
      id,
      title,
      detail: reportActionFailure(action, error, {
        context: { sessionId },
        ...(refused === undefined ? {} : { refused })
      }),
      status: "failed",
      target: { kind: "session", sessionId }
    });
  return {
    open: () => void navigateToSession(sessionId),
    newChatInSpace: (spaceId) => void navigateNewChat(spaceId),
    rename,
    togglePin: () => toggleSessionPin(sessionId),
    move: (spaceId) => {
      moveSessionToSpace(sessionId, spaceId).catch(
        fail(
          `move-fail:${sessionId}`,
          "Couldn’t move chat",
          "move chat to Space",
          "Wait for its work to finish, then move it again."
        )
      );
    },
    export: (format) => {
      exportSession(sessionId, format).catch(
        fail(`export-fail:${sessionId}`, "Couldn’t export chat", "export chat")
      );
    },
    archive: () => {
      void confirmArchiveChat(sessionId).then((confirmed) =>
        confirmed
          ? archiveSession(sessionId).catch(
              fail(`archive-fail:${sessionId}`, "Couldn’t archive chat", "archive chat")
            )
          : undefined
      );
    }
  };
}

export function useSessionMenu(
  sessions: ReadonlyArray<SessionListItem>,
  spaces: Space[],
  { mutable = true }: { mutable?: boolean } = {}
): {
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  openMenu: (sessionId: string, position: ContextMenuPosition) => void;
  menu: ReactNode;
} {
  const pinnedSessionIds = useStore((s) => s.prefs.pinnedSessionIds);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [state, setState] = useState<ContextMenuState | null>(null);
  const openMenu = useCallback(
    (sessionId: string, position: ContextMenuPosition) => setState({ sessionId, ...position }),
    []
  );
  const session = state ? sessionById(sessions, state.sessionId) : undefined;

  const menu = (
    <ContextMenu
      state={state}
      onClose={() => setState(null)}
      entries={
        state
          ? sessionMenuEntries({
              target: {
                spaceId: session === undefined ? null : spaceIdOf(session.space),
                publicRef: session?.public_ref ?? null,
                pinned: pinnedSessionIds.includes(state.sessionId)
              },
              spaces,
              mutable,
              handlers: sessionMenuHandlers(state.sessionId, {
                rename: () => setRenamingId(state.sessionId)
              })
            })
          : []
      }
    />
  );
  return {
    renamingId,
    setRenamingId,
    openMenu,
    menu
  };
}
