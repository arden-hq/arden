import {
  HISTORY_WINDOW,
  OUTPUT_PART,
  splitAttachedFiles,
  stripCitationMarkers,
  type HistoryMessage
} from "@arden-hq/protocol/chat";
import { spaceIdOf, type ArchivedSession } from "@arden-hq/protocol/sessions";
import { SPACE_INSTRUCTIONS, SPACE_STATE } from "@arden-hq/protocol/spaces";
import { countOf, quoted } from "@arden-hq/std/count";
import { ROLE } from "@arden-hq/std/message-vocabulary";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  permanentlyDeleteArchivedSession,
  restoreArchivedSession
} from "@/actions/session-archive";
import { exportSession } from "@/actions/sessions";
import { permanentlyDeleteArchivedSpace, restoreArchivedSpace } from "@/actions/spaces/effects";
import { getChatHistoryApi, pageBefore } from "@/api/chat";
import type { Space } from "@/api/types";
import { readWikiPage, wikiMomentAt, type WikiPageSummary } from "@/api/wiki";
import { ChevronUp, Download } from "@/components/icons";
import { Card, Section, Stack } from "@/components/layout/Layout";
import { Bubble, MessageContent } from "@/components/layout/MessageContent";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Markdown } from "@/components/ui/Markdown";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { Spinner } from "@/components/ui/Spinner";
import { archivedChatName } from "@/domain/chat/sessionPresentation";
import { restoreArchivedMemoryPage } from "@/features/settings/components/archive/archiveActions";
import {
  archivedWhen,
  type ArchivePreviewTarget
} from "@/features/settings/components/archive/archiveModel";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSkeletonRows,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { showNotice } from "@/lib/toast/toast";

const HISTORY_PAGE_SIZE = 60;

function messageTextOf(message: HistoryMessage): string {
  if (message.role === ROLE.tool) return "";
  if (message.role === ROLE.assistant) {
    const parts = message.output_parts
      .filter((part) => part.type === OUTPUT_PART.text)
      .map((part) => part.text);
    const raw = parts.length > 0 ? parts.join("\n\n") : message.content;
    return stripCitationMarkers(raw).trim();
  }
  const { text } = splitAttachedFiles(message.content);
  return text.trim() || message.content.trim();
}

export function ArchivePreview({
  target,
  spaceNames,
  archivedChats,
  onBack,
  onOpenTarget
}: {
  readonly target: ArchivePreviewTarget;
  readonly spaceNames: ReadonlyMap<string, string>;
  readonly archivedChats: ReadonlyArray<ArchivedSession>;
  readonly onBack: () => void;
  readonly onOpenTarget: (next: ArchivePreviewTarget) => void;
}): React.JSX.Element {
  switch (target.kind) {
    case "chat":
      return (
        <ArchivedChatPreview
          key={target.session.session_id}
          session={target.session}
          spaceNames={spaceNames}
          onBack={onBack}
        />
      );
    case "space":
      return (
        <ArchivedSpacePreview
          key={target.space.space_id}
          space={target.space}
          chats={archivedChats.filter((chat) => spaceIdOf(chat.space) === target.space.space_id)}
          onBack={onBack}
          onOpenChat={(session) => onOpenTarget({ kind: "chat", session })}
        />
      );
    case "memory":
      return <ArchivedMemoryPreview key={target.page.pageId} page={target.page} onBack={onBack} />;
  }
}

function ArchivedChatPreview({
  session,
  spaceNames,
  onBack
}: {
  readonly session: ArchivedSession;
  readonly spaceNames: ReadonlyMap<string, string>;
  readonly onBack: () => void;
}) {
  const title = archivedChatName(session);
  const spaceId = spaceIdOf(session.space);
  const spaceName = spaceId === null ? undefined : spaceNames.get(spaceId);
  const action = useMutationState();
  const exporting = useMutationState();
  const earlier = useMutationState();
  const [olderPages, setOlderPages] = useState<{
    readonly messages: HistoryMessage[];
    readonly beforeCursor: string | null;
    readonly hasMore: boolean;
  } | null>(null);

  const initial = useQuery(
    {
      queryKey: ["archive-chat-history", session.session_id],
      queryFn: () =>
        getChatHistoryApi({
          sessionId: session.session_id,
          limit: HISTORY_PAGE_SIZE
        })
    },
    queryClient
  );

  const loadError =
    initial.isFetching || initial.error === null ? null : userErrorText(initial.error);
  const allMessages =
    olderPages !== null
      ? [...olderPages.messages, ...(initial.data?.messages ?? [])]
      : (initial.data?.messages ?? []);
  const beforeCursor =
    olderPages !== null ? olderPages.beforeCursor : pageBefore(initial.data?.page);
  const hasMore =
    olderPages !== null ? olderPages.hasMore : (initial.data?.page.has_more_before ?? false);

  const loadEarlier = () => {
    if (earlier.busy || beforeCursor === null) return;
    void earlier.run(async () => {
      const response = await getChatHistoryApi({
        sessionId: session.session_id,
        limit: HISTORY_PAGE_SIZE,
        window: { kind: HISTORY_WINDOW.before, cursor: beforeCursor }
      });
      setOlderPages((current) => ({
        messages: [...response.messages, ...(current?.messages ?? [])],
        beforeCursor: pageBefore(response.page),
        hasMore: response.page.has_more_before
      }));
    });
  };

  const handleExport = () =>
    void exporting.run(async () => {
      await exportSession(session.session_id, "markdown");
      showNotice({ title: "Chat exported as Markdown" });
    });

  const handleRestore = () =>
    void action.run(async () => {
      await restoreArchivedSession(session.session_id);
      showNotice({ title: `${title} restored` });
      onBack();
    });

  const handleDelete = () =>
    void action.run(async () => {
      await permanentlyDeleteArchivedSession(session.session_id);
      showNotice({ title: `${title} deleted` });
      onBack();
    });

  const visibleMessages = allMessages.filter(
    (msg) => msg.role !== ROLE.tool && messageTextOf(msg).length > 0
  );

  return (
    <>
      <SettingsSubPage title={title} backLabel="Archive" onBack={onBack} />
      <SettingsPageAction>
        <Stack row nowrap gap="sm">
          <Button
            size="sm"
            variant="quiet"
            disabled={exporting.busy || action.busy}
            onClick={handleExport}
          >
            <Download size={ICON.XS} aria-hidden />
            {exporting.busy ? "Exporting…" : "Export"}
          </Button>
          <Button size="sm" variant="secondary" disabled={action.busy} onClick={handleRestore}>
            Restore
          </Button>
          <ConfirmAction
            busy={action.busy}
            label={`Delete ${quoted(title)} for good`}
            confirmLabel="Delete"
            description="Also removes this chat’s instruction, permission and decision history. This can’t be undone."
            onConfirm={handleDelete}
          >
            Delete
          </ConfirmAction>
        </Stack>
      </SettingsPageAction>

      <Stack gap="lg">
        <Stack row gap="sm">
          {spaceName !== undefined && (
            <Badge variant="filled" shape="pill" size="md">
              {spaceName}
            </Badge>
          )}
          <Text as="span" size="detail" tone="muted">
            {[
              `Archived ${archivedWhen(session.archived_at)}`,
              session.message_count === 0
                ? "No messages"
                : countOf(session.message_count, "message"),
              "Read-only"
            ].join(" · ")}
          </Text>
        </Stack>

        {action.error && <SettingsError title="Couldn’t finish" message={action.error} />}
        {exporting.error && (
          <SettingsError title="Couldn’t export this chat" message={exporting.error} />
        )}
        {earlier.error && (
          <SettingsError title="Couldn’t load earlier messages" message={earlier.error} />
        )}
        {loadError && (
          <SettingsError
            title="Couldn’t load messages"
            message={loadError}
            onRetry={() => void initial.refetch()}
          />
        )}

        {initial.isPending && (
          <SettingsSkeletonRows count={3} columns="skill" title={240} sub={180} />
        )}

        {!initial.isPending && loadError === null && visibleMessages.length === 0 && !hasMore && (
          <SettingsEmpty title="This chat has no messages" />
        )}

        {!initial.isPending &&
          (visibleMessages.length > 0 || (hasMore && beforeCursor !== null)) && (
            <Stack gap="lg">
              {hasMore && beforeCursor !== null && (
                <div className="flex justify-center">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={earlier.busy}
                    onClick={loadEarlier}
                  >
                    {earlier.busy ? (
                      <Spinner size={ICON.XS} />
                    ) : (
                      <ChevronUp size={ICON.XS} aria-hidden />
                    )}
                    Load earlier messages
                  </Button>
                </div>
              )}
              {visibleMessages.length > 0 && (
                <Stack gap="lg">
                  {visibleMessages.map((msg) => {
                    const text = messageTextOf(msg);
                    if (msg.role === ROLE.user) {
                      return (
                        <MessageContent key={msg.message_id} kind="end">
                          <Bubble kind="user">
                            <div className="whitespace-pre-wrap text-body leading-[var(--leading-body)]">
                              {text}
                            </div>
                          </Bubble>
                        </MessageContent>
                      );
                    }
                    return (
                      <div key={msg.message_id} className="min-w-0">
                        <Bubble kind="assistant">
                          <Markdown content={text} />
                        </Bubble>
                      </div>
                    );
                  })}
                </Stack>
              )}
            </Stack>
          )}
      </Stack>
    </>
  );
}

function ArchivedSpacePreview({
  space,
  chats,
  onBack,
  onOpenChat
}: {
  readonly space: Space;
  readonly chats: ReadonlyArray<ArchivedSession>;
  readonly onBack: () => void;
  readonly onOpenChat: (session: ArchivedSession) => void;
}) {
  const action = useMutationState();
  const archivedAt = space.state.kind === SPACE_STATE.archived ? space.state.archived_at : null;
  const instructionsText =
    space.instructions.kind === SPACE_INSTRUCTIONS.manual ||
    space.instructions.kind === SPACE_INSTRUCTIONS.generated
      ? space.instructions.text
      : null;

  const handleRestore = () =>
    void action.run(async () => {
      await restoreArchivedSpace(space.space_id);
      showNotice({ title: `${space.name} restored` });
      onBack();
    });

  const handleDelete = () =>
    void action.run(async () => {
      await permanentlyDeleteArchivedSpace(space.space_id);
      showNotice({ title: `${space.name} deleted` });
      onBack();
    });

  return (
    <>
      <SettingsSubPage title={space.name} backLabel="Archive" onBack={onBack} />
      <SettingsPageAction>
        <Stack row nowrap gap="sm">
          <Button size="sm" variant="secondary" disabled={action.busy} onClick={handleRestore}>
            Restore
          </Button>
          <ConfirmAction
            busy={action.busy}
            label={`Delete ${quoted(space.name)} for good`}
            confirmLabel="Delete"
            description="Removes this Space, its Tasks, and its instructions for good. Its archived chats stay in Archive as standalone chats, and its Memory page is kept."
            onConfirm={handleDelete}
          >
            Delete
          </ConfirmAction>
        </Stack>
      </SettingsPageAction>

      <Stack gap="lg">
        <Text as="span" size="detail" tone="muted">
          {[
            archivedAt === null ? "Archived Space" : `Archived ${archivedWhen(archivedAt)}`,
            countOf(chats.length, "archived chat"),
            "Read-only"
          ].join(" · ")}
        </Text>

        {action.error && <SettingsError title="Couldn’t finish" message={action.error} />}

        {instructionsText !== null && (
          <Section label="Instructions">
            <Card>
              <Markdown content={instructionsText} />
            </Card>
          </Section>
        )}

        <Section label="Archived chats" meta={String(chats.length)}>
          {chats.length === 0 ? (
            <SettingsEmpty title="No archived chats in this Space" />
          ) : (
            <SettingsRows>
              {chats.map((chat) => (
                <SettingsDataRow
                  key={chat.session_id}
                  columns="skill"
                  title={archivedChatName(chat)}
                  sub={[
                    `Archived ${archivedWhen(chat.archived_at)}`,
                    countOf(chat.message_count, "message")
                  ].join(" · ")}
                  onOpen={() => onOpenChat(chat)}
                />
              ))}
            </SettingsRows>
          )}
        </Section>
      </Stack>
    </>
  );
}

function ArchivedMemoryPreview({
  page,
  onBack
}: {
  readonly page: WikiPageSummary;
  readonly onBack: () => void;
}) {
  const action = useMutationState();
  const read = useQuery(
    {
      queryKey: ["archive-memory-page", page.pageId, page.version],
      queryFn: ({ signal }) => readWikiPage(page.pageId, { signal })
    },
    queryClient
  );
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const updatedAt = wikiMomentAt(page.updated);

  const handleRestore = () =>
    void action.run(async () => {
      await restoreArchivedMemoryPage(page.pageId);
      showNotice({ title: `${page.title} restored to Memory` });
      onBack();
    });

  return (
    <>
      <SettingsSubPage title={page.title} backLabel="Archive" onBack={onBack} />
      <SettingsPageAction>
        <Button size="sm" variant="secondary" disabled={action.busy} onClick={handleRestore}>
          Restore
        </Button>
      </SettingsPageAction>

      <Stack gap="lg">
        <Stack row gap="sm">
          <Badge variant="filled" shape="rounded" size="md" className="font-mono">
            {page.path}
          </Badge>
          <Text as="span" size="detail" tone="muted">
            {[
              updatedAt === null ? "Archived" : `Archived ${archivedWhen(updatedAt)}`,
              "Read-only"
            ].join(" · ")}
          </Text>
        </Stack>

        {action.error && <SettingsError title="Couldn’t restore" message={action.error} />}
        {loadError && (
          <SettingsError
            title="Couldn’t load page"
            message={loadError}
            onRetry={() => void read.refetch()}
          />
        )}

        {read.isPending && <SettingsSkeletonRows count={3} columns="skill" title={220} sub={160} />}

        {read.data !== undefined && (
          <Card>
            <MarkdownDocument content={read.data.content} />
          </Card>
        )}
      </Stack>
    </>
  );
}
