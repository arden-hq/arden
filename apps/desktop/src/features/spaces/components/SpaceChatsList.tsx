import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { useMemo, type ReactNode } from "react";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import type { SpaceDetail } from "@arden-hq/protocol/spaces";
import { navigateNewChat, navigateToSession } from "@/actions/navigation";
import { prefetchSession } from "@/actions/prefetch";
import { usePreview } from "@/components/domain/preview/usePreview";
import { useSessionMenu } from "@/components/domain/session-menu/useSessionMenu";
import { SessionRenameField } from "@/components/domain/session-menu/SessionRenameField";
import { InlineError } from "@/components/ui/InlineError";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { PanelRow } from "@/components/ui/PanelRows";
import { SurfaceBody } from "@/components/layout/Layout";
import { railDot } from "@/components/workspace/RailDot";
import { MessageSquare, Plus } from "@/components/icons";
import { chatName } from "@/domain/chat/sessionPresentation";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { sessionPages, useSessionPage } from "@/stores/session-pages";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { spaceChats } from "../lib/chatRows";
import { LOAD_PHASE } from "@/lib/data/loadView";

const sessionName = (row: { readonly name: SessionName } | undefined): string | null =>
  row === undefined ? null : nameText(row.name);

export function SpaceChatsList({
  detail,
  mutable,
  onClose
}: {
  detail: SpaceDetail;
  mutable: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);
  const sessionRows = useStore((state) => state.sessions);
  const recordsById = useStore((state) => state.spaces.recordsById);
  const recordOrder = useStore((state) => state.spaces.recordOrder);
  const menuSpaces = useMemo(
    () => recordOrder.flatMap((id) => (recordsById[id] ? [recordsById[id]] : [])),
    [recordOrder, recordsById]
  );
  const sessionMenu = useSessionMenu(sessionRows, menuSpaces, { mutable });
  const pageKey = `space:${detail.key}` as const;
  const page = useSessionPage(pageKey, 0);
  const row = (sessionId: string) => sessionRows.find((entry) => entry.session_id === sessionId);
  const rows = useMemo(() => spaceChats(detail.key, sessionRows), [detail.key, sessionRows]);
  const open = (sessionId: string) => {
    onClose();
    void navigateToSession(sessionId);
  };
  const menuAt = (sessionId: string, position: ContextMenuPosition) =>
    sessionMenu.openMenu(sessionId, position);
  const failure = page.status.kind === LOAD_PHASE.error && (
    <InlineError onRetry={() => void sessionPages.load(pageKey, "refresh")}>
      Couldn’t refresh chats.
    </InlineError>
  );
  return (
    <>
      <SurfaceBody
        kind="list"
        label="Chats"
        notice={failure}
        rows={(page.loaded ? rows : []).map((chat) => {
          const id = chat.session_id;
          const lead = (
            <MessageSquare
              size={ICON.XS}
              aria-hidden
              className={workingIds.has(id) ? "text-ink" : "text-muted"}
            />
          );
          return (
            <li key={id}>
              {sessionMenu.renamingId === id ? (
                <PanelRow editing lead={lead}>
                  <SessionRenameField
                    sessionId={id}
                    name={sessionName(row(id))}
                    onDone={() => sessionMenu.setRenamingId(null)}
                  />
                </PanelRow>
              ) : (
                <SpaceChatItem
                  id={id}
                  sessionRef={row(id)?.public_ref ?? id}
                  name={chatName(chat)}
                  lead={lead}
                  unread={unreadIds.has(id)}
                  onOpen={() => open(id)}
                  onMenu={menuAt}
                />
              )}
            </li>
          );
        })}
        end={
          page.loaded &&
          mutable && (
            <li>
              <PanelRow
                as="button"
                quiet
                lead={<Plus size={ICON.SM} aria-hidden />}
                label="New chat"
                onClick={() => {
                  onClose();
                  void navigateNewChat(detail.key);
                }}
              />
            </li>
          )
        }
      />
      {sessionMenu.menu}
    </>
  );
}

function SpaceChatItem({
  id,
  sessionRef,
  name,
  lead,
  unread,
  onOpen,
  onMenu
}: {
  readonly id: string;
  readonly sessionRef: string;
  readonly name: string;
  readonly lead: ReactNode;
  readonly unread: boolean;
  readonly onOpen: () => void;
  readonly onMenu: (sessionId: string, position: ContextMenuPosition) => void;
}) {
  const preview = usePreview(
    { kind: "session", ref: sessionRef },
    { label: name, side: "inline", warm: () => void prefetchSession(id) }
  );
  const menuTriggers = rowMenuTriggers((at) => onMenu(id, at));
  return (
    <>
      <PanelRow
        as="button"
        lead={lead}
        label={
          <>
            {unread && <span className="sr-only">Unread: </span>}
            {name}
          </>
        }
        end={unread ? { kind: "value", node: railDot("unread").mark } : undefined}
        bind={preview.triggerProps}
        onClick={onOpen}
        onContextMenu={menuTriggers.onContextMenu}
        onKeyDown={menuTriggers.onKeyDown}
      />
      {preview.card}
    </>
  );
}
