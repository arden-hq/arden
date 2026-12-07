import { useMemo, type ReactNode } from "react";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import type { SpaceDetail } from "@arden-hq/protocol/spaces";
import { navigateNewChat, navigateToSession } from "@/actions/navigation";
import { usePreview } from "@/components/domain/preview/usePreview";
import { SessionRenameField } from "@/components/domain/session-menu/SessionRenameField";
import { useSessionMenu } from "@/components/domain/session-menu/useSessionMenu";
import { ChevronRight, Plus } from "@/components/icons";
import { Stack, SurfaceBody } from "@/components/layout/Layout";
import { SpaceListCard, SpaceOpenSection } from "@/components/layout/SpacePeekLayout";
import { Button } from "@/components/ui/Button";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { railDot } from "@/components/workspace/RailDot";
import { chatName, spaceListedChats } from "@/domain/chat/sessionPresentation";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { ICON } from "@/lib/theme/icons";
import {
  cancelScheduledPrefetch,
  prefetchSession,
  schedulePrefetchSession
} from "@/session-sync/prefetch";
import { useStore } from "@/stores";
import { sessionPages, useSessionPage } from "@/stores/session-pages";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";

const sessionName = (row: { readonly name: SessionName } | undefined): string | null =>
  row === undefined ? null : nameText(row.name);

function useSpaceChatsData(
  detail: SpaceDetail,
  mutable: boolean,
  onClose: () => void,
  remaining: number
) {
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
  const page = useSessionPage(pageKey, remaining);
  const rows = useMemo(() => spaceListedChats(sessionRows, detail.key), [detail.key, sessionRows]);
  const row = (sessionId: string) => sessionRows.find((entry) => entry.session_id === sessionId);
  const open = (sessionId: string) => {
    onClose();
    void navigateToSession(sessionId);
  };
  const menuAt = (sessionId: string, position: ContextMenuPosition) =>
    sessionMenu.openMenu(sessionId, position);
  const refresh = () => void sessionPages.load(pageKey, "refresh");
  return {
    workingIds,
    unreadIds,
    sessionMenu,
    page,
    rows,
    row,
    open,
    menuAt,
    refresh
  };
}

export function SpaceChatsSection({
  detail,
  mutable,
  divider,
  previewCap,
  onClose,
  onOpenAllChats
}: {
  detail: SpaceDetail;
  mutable: boolean;
  divider: boolean;
  previewCap: number;
  onClose: () => void;
  onOpenAllChats: () => void;
}): React.JSX.Element {
  const chats = useSpaceChatsData(detail, mutable, onClose, Number.POSITIVE_INFINITY);
  const listed = chats.page.loaded ? chats.rows : [];
  const shown = listed.slice(0, previewCap);
  const hasMore = listed.length > shown.length || chats.page.cursor !== null;
  const moreLabel = chats.page.cursor !== null ? "All chats" : `All ${listed.length} chats`;
  return (
    <>
      <SpaceOpenSection
        label="Chats"
        count={chats.page.cursor !== null ? undefined : listed.length}
        divider={divider}
        action={
          mutable ? (
            <Button
              size="sm"
              variant="ghost"
              textRole="add"
              leadingIcon={<Plus size={ICON.XS} aria-hidden />}
              onClick={() => {
                onClose();
                void navigateNewChat(detail.key);
              }}
            >
              New chat
            </Button>
          ) : undefined
        }
      >
        {chats.page.status.kind === LOAD_PHASE.error && (
          <InlineError onRetry={chats.refresh}>Couldn’t refresh chats.</InlineError>
        )}
        {chats.page.loaded && shown.length === 0 && (
          <ListRow quiet label="No chats in this Space" />
        )}
        {shown.map((chat) => {
          const id = chat.session_id;
          if (chats.sessionMenu.renamingId === id) {
            return (
              <ListRow key={id} className="inline-edit-host" data-editing="">
                <SessionRenameField
                  sessionId={id}
                  name={sessionName(chats.row(id))}
                  onDone={() => chats.sessionMenu.setRenamingId(null)}
                />
              </ListRow>
            );
          }
          return (
            <SpaceChatRow
              key={id}
              id={id}
              sessionRef={chats.row(id)?.public_ref ?? id}
              name={chatName(chat)}
              working={chats.workingIds.has(id)}
              unread={chats.unreadIds.has(id)}
              onOpen={() => chats.open(id)}
              onMenu={chats.menuAt}
            />
          );
        })}
        {hasMore && (
          <ListRow
            as="button"
            quiet
            density="compact"
            data-nested-opener="chats"
            label={moreLabel}
            end={{ kind: "chevron", node: <ChevronRight size={ICON.XS} aria-hidden /> }}
            onClick={onOpenAllChats}
          />
        )}
      </SpaceOpenSection>
      {chats.sessionMenu.menu}
    </>
  );
}

export function SpaceAllChats({
  detail,
  mutable,
  onClose
}: {
  detail: SpaceDetail;
  mutable: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const chats = useSpaceChatsData(detail, mutable, onClose, 0);
  const listed = chats.page.loaded ? chats.rows : [];
  return (
    <>
      <SurfaceBody kind="peek">
        <Stack gap="sm">
          {chats.page.status.kind === LOAD_PHASE.error && (
            <InlineError onRetry={chats.refresh}>Couldn’t refresh chats.</InlineError>
          )}
          <SpaceListCard label="All chats">
            {chats.page.loaded && listed.length === 0 && (
              <ListRow quiet label="No chats in this Space" />
            )}
            {listed.map((chat) => {
              const id = chat.session_id;
              if (chats.sessionMenu.renamingId === id) {
                return (
                  <ListRow key={id} className="inline-edit-host" data-editing="">
                    <SessionRenameField
                      sessionId={id}
                      name={sessionName(chats.row(id))}
                      onDone={() => chats.sessionMenu.setRenamingId(null)}
                    />
                  </ListRow>
                );
              }
              return (
                <SpaceChatRow
                  key={id}
                  id={id}
                  sessionRef={chats.row(id)?.public_ref ?? id}
                  name={chatName(chat)}
                  working={chats.workingIds.has(id)}
                  unread={chats.unreadIds.has(id)}
                  onOpen={() => chats.open(id)}
                  onMenu={chats.menuAt}
                />
              );
            })}
          </SpaceListCard>
        </Stack>
      </SurfaceBody>
      {chats.sessionMenu.menu}
    </>
  );
}

function SpaceChatRow({
  id,
  sessionRef,
  name,
  working,
  unread,
  onOpen,
  onMenu
}: {
  readonly id: string;
  readonly sessionRef: string;
  readonly name: string;
  readonly working: boolean;
  readonly unread: boolean;
  readonly onOpen: () => void;
  readonly onMenu: (sessionId: string, position: ContextMenuPosition) => void;
}) {
  const preview = usePreview({ kind: "session", ref: sessionRef }, { label: name, side: "inline" });
  const menuTriggers = rowMenuTriggers((at) => onMenu(id, at));
  let endMark: ReactNode = null;
  if (working) endMark = railDot("working").mark;
  else if (unread) endMark = railDot("unread").mark;
  return (
    <>
      <ListRow
        as="button"
        label={
          <span className={unread ? "font-semibold text-ink" : undefined}>
            {unread && <span className="sr-only">Unread: </span>}
            {name}
          </span>
        }
        end={endMark !== null ? { kind: "value", node: endMark } : undefined}
        bind={preview.triggerProps}
        onPointerEnter={() => schedulePrefetchSession(id)}
        onPointerLeave={() => cancelScheduledPrefetch(id)}
        onPointerDown={(event) => {
          if ("onPointerDown" in preview.triggerProps) preview.triggerProps.onPointerDown();
          if (event.button === 0) prefetchSession(id);
        }}
        onClick={onOpen}
        onContextMenu={menuTriggers.onContextMenu}
        onKeyDown={menuTriggers.onKeyDown}
      />
      {preview.card}
    </>
  );
}
