import {
  WIKI_CHAT_NAME,
  WIKI_CHAT_SOURCE,
  WIKI_CHAT_SPACE,
  WIKI_CHAT_SUMMARY
} from "@arden-hq/protocol/wiki";
import { upperFirst } from "@arden-hq/std/text";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { usePreview } from "@/components/domain/preview/usePreview";
import {
  ReferenceList,
  ReferenceRow,
  HistoryRows,
  HistoryRow
} from "@/components/layout/ReferenceList";
import { ListState } from "@/components/layout/ListState";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { chatPlaceLine } from "@/domain/chat/chatPlace";
import { LOAD_PHASE, loadView } from "@/lib/data/loadView";
import { formatMessageTime } from "@/lib/format/format";
import { MessageCircle } from "@/components/icons";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { createTabs } from "@/components/ui/Tabs";
import { TabPanels } from "@/components/ui/TabPanels";
import { useTabDirection } from "@/components/ui/useTabDirection";
import { MemoryDiffOverlay } from "@/features/memory/components/MemoryDiffOverlay";
import { pageEditStat } from "@/features/memory/components/memoryDiff";
import type {
  MemoryArtifactDetail,
  MemoryLink,
  PageEditEvent,
  PageEditHistory,
  PageLinks
} from "@/features/memory/lib/notebookTypes";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import {
  type MemoryInspectorPane,
  INSPECTOR_PANE
} from "@/features/memory/components/memoryInspectorPane";
import { ICON } from "@/lib/theme/icons";

const PANE_ORDER: readonly MemoryInspectorPane[] = [INSPECTOR_PANE.links, INSPECTOR_PANE.activity];
const LINK_DIRECTION = { chats: "chats", outgoing: "outgoing", incoming: "incoming" } as const;
type LinkDirection = (typeof LINK_DIRECTION)[keyof typeof LINK_DIRECTION];
const LINK_DIRECTION_ORDER: readonly LinkDirection[] = [
  LINK_DIRECTION.outgoing,
  LINK_DIRECTION.incoming,
  LINK_DIRECTION.chats
];

const { Tabs, Tab } = createTabs<LinkDirection>();
const ACTIVITY_PREVIEW = 8;

function stem(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/, "");
}

function parentDir(path: string): string {
  return path.includes("/") ? path.split("/").slice(0, -1).join("/") : "";
}

const savedDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function IncomingLinkRow({
  sourcePath,
  title,
  links,
  disabled,
  onOpen
}: {
  readonly sourcePath: string;
  readonly title: string;
  readonly links: readonly MemoryLink[];
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const preview = usePreview(
    { kind: "memory", path: sourcePath },
    {
      label: title,
      side: "inline",
      citations: links.map((link) => ({ link: link.context, mention: link.display }))
    }
  );
  return (
    <>
      <ReferenceRow
        label={title}
        disabled={disabled}
        trigger={preview.triggerProps}
        onClick={onOpen}
      />
      {preview.card}
    </>
  );
}

export function MemoryInspector({
  page,
  links,
  history,
  linksLoading,
  historyLoading,
  linkError,
  historyError,
  navigationDisabled,
  titleForPath,
  onNavigate,
  onRetryLinks,
  onClose,
  onOpenDiff,
  activePane = "links"
}: {
  page: MemoryArtifactDetail;
  links: PageLinks | null;
  history: PageEditHistory | null;
  linksLoading: boolean;
  historyLoading: boolean;
  linkError: string | null;
  historyError: string | null;
  navigationDisabled: boolean;
  titleForPath: (path: string) => string | undefined;
  onNavigate: (path: string, anchor: string | null) => void;
  onRetryLinks: () => void;
  onClose: () => void;
  onOpenDiff?: (event: PageEditEvent, trigger: HTMLButtonElement) => void;
  activePane?: MemoryInspectorPane;
}): React.JSX.Element {
  const contentRef = useRef<HTMLDivElement>(null);
  const pane = activePane;
  const [linkDirection, setLinkDirection] = useState<LinkDirection>("outgoing");
  const [localDiffEvent, setLocalDiffEvent] = useState<PageEditEvent | null>(null);
  const [localDiffOpen, setLocalDiffOpen] = useState(false);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const paneDirection = useTabDirection(PANE_ORDER, pane);
  const linkDirectionMotion = useTabDirection(LINK_DIRECTION_ORDER, linkDirection);

  const pageChanged = useDepsChanged([page.path]);
  if (pageChanged) {
    setLinkDirection("outgoing");
    setLocalDiffEvent(null);
    setLocalDiffOpen(false);
    setActivityExpanded(false);
  }

  const outgoing = useMemo(() => {
    const seen = new Set<string>();
    const rows: MemoryLink[] = [];
    for (const link of links?.outgoing ?? []) {
      const key = link.resolvedPath ?? link.target;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(link);
    }
    return rows;
  }, [links]);

  const backlinkGroups = useMemo(() => {
    const groups = new Map<string, MemoryLink[]>();
    for (const link of links?.backlinks ?? []) {
      const group = groups.get(link.sourcePath);
      if (group) group.push(link);
      else groups.set(link.sourcePath, [link]);
    }
    return [...groups];
  }, [links]);

  const cameFrom = links?.cameFrom ?? [];

  const events = useMemo(() => {
    const list = [...(history?.events ?? [])];
    list.sort((a, b) => b.sequence - a.sequence);
    return list;
  }, [history]);
  const visibleEvents = activityExpanded ? events : events.slice(0, ACTIVITY_PREVIEW);
  const openDiff = (event: PageEditEvent, trigger: HTMLButtonElement) => {
    if (onOpenDiff) {
      onOpenDiff(event, trigger);
      return;
    }
    setLocalDiffEvent(event);
    setLocalDiffOpen(true);
  };

  const historyView = loadView({
    error: Boolean(historyError),
    loading: historyLoading && !history,
    empty: events.length === 0
  });
  const renderLinkBody = (): ReactNode => {
    if (linkError) {
      return (
        <ListState>
          <InlineError onRetry={onRetryLinks}>{linkError}</InlineError>
        </ListState>
      );
    }
    if (linksLoading && !links)
      return (
        <ListState>
          <Skeleton height="2rem" />
        </ListState>
      );
    return (
      <TabPanels value={linkDirection} direction={linkDirectionMotion}>
        {linkDirection === LINK_DIRECTION.outgoing && (
          <ReferenceList>
            {outgoing.length === 0 && <EmptyLine>No outgoing links.</EmptyLine>}
            {outgoing.map((link) => {
              const path = link.resolvedPath;
              return (
                <OutgoingLinkRow
                  key={path ?? link.target}
                  path={path}
                  title={link.display || (path ? (titleForPath(path) ?? stem(path)) : link.target)}
                  disabled={navigationDisabled || !path}
                  onOpen={() => path && onNavigate(path, link.heading)}
                />
              );
            })}
          </ReferenceList>
        )}
        {linkDirection === LINK_DIRECTION.chats && (
          <div>
            {cameFrom.length === 0 && (
              <ListState>
                <EmptyLine>No chats yet.</EmptyLine>
              </ListState>
            )}
            {cameFrom.length > 0 && (
              <ReferenceList heading="Came from">
                {cameFrom.map((chat) => (
                  <ReferenceRow
                    key={chat.sessionRef}
                    lead={<MessageCircle size={ICON.XS} aria-hidden />}
                    label={
                      chat.name.kind === WIKI_CHAT_NAME.named ? (
                        chat.name.name
                      ) : (
                        <span className="text-muted">Untitled chat</span>
                      )
                    }
                    summary={
                      chat.summary.kind === WIKI_CHAT_SUMMARY.summarized
                        ? inlineLabel(chat.summary.text)
                        : undefined
                    }
                    metadata={chatPlaceLine({
                      name: chat.name.kind === WIKI_CHAT_NAME.named ? chat.name.name : null,
                      spaceName: chat.space.kind === WIKI_CHAT_SPACE.space ? chat.space.name : null,
                      when:
                        chat.source.kind === WIKI_CHAT_SOURCE.saved
                          ? savedDay.format(new Date(chat.source.at))
                          : null
                    })}
                    onClick={() =>
                      void navigateToAppDestinationRef({
                        kind: "session",
                        session_ref: chat.sessionRef
                      })
                    }
                  />
                ))}
              </ReferenceList>
            )}
          </div>
        )}
        {linkDirection === LINK_DIRECTION.incoming && (
          <ReferenceList>
            {backlinkGroups.length === 0 && <EmptyLine>No incoming links.</EmptyLine>}
            {backlinkGroups.map(([sourcePath, group]) => (
              <IncomingLinkRow
                key={sourcePath}
                sourcePath={sourcePath}
                title={titleForPath(sourcePath) ?? stem(sourcePath)}
                links={group.slice(0, 2)}
                disabled={navigationDisabled}
                onOpen={() => onNavigate(sourcePath, null)}
              />
            ))}
          </ReferenceList>
        )}
      </TabPanels>
    );
  };
  const linkBody = renderLinkBody();

  return (
    <>
      <SurfaceHead
        title={
          pane === INSPECTOR_PANE.activity ? (
            <BlurSwap swapKey={pane}>{upperFirst(pane)}</BlurSwap>
          ) : undefined
        }
        nav={
          pane === INSPECTOR_PANE.links ? (
            <Tabs
              value={linkDirection}
              onChange={setLinkDirection}
              variant="pill"
              label="Link direction"
            >
              <Tab value="outgoing" label="Outgoing" count={outgoing.length} />
              <Tab value="incoming" label="Incoming" count={links?.totalBacklinks ?? 0} />
              <Tab value="chats" label="Chats" count={cameFrom.length} />
            </Tabs>
          ) : undefined
        }
        onClose={onClose}
        closeLabel="Close peek"
      />

      <SurfaceBody kind="peek" ref={contentRef}>
        <TabPanels value={pane} direction={paneDirection}>
          {pane === INSPECTOR_PANE.links && linkBody}

          {pane === INSPECTOR_PANE.activity && (
            <div>
              {historyView === LOAD_PHASE.error && (
                <ListState>
                  <InlineError>{historyError}</InlineError>
                </ListState>
              )}
              {historyView === LOAD_PHASE.loading && (
                <ListState>
                  <Skeleton height="2rem" />
                </ListState>
              )}
              {historyView === LOAD_PHASE.empty && (
                <ListState>
                  <EmptyLine>No edits recorded.</EmptyLine>
                </ListState>
              )}
              {historyView === LOAD_PHASE.ready && (
                <HistoryRows
                  toggle={
                    events.length > ACTIVITY_PREVIEW
                      ? {
                          label: activityExpanded
                            ? "Show fewer"
                            : `All ${history?.total ?? events.length} events ›`,
                          onToggle: () => setActivityExpanded((expanded) => !expanded)
                        }
                      : undefined
                  }
                >
                  {visibleEvents.map((event) => (
                    <HistoryRow
                      key={event.id}
                      time={formatMessageTime(Date.parse(event.occurredAt))}
                      actor={event.actor}
                      stat={pageEditStat(event)}
                      onOpen={(trigger) => openDiff(event, trigger)}
                    />
                  ))}
                </HistoryRows>
              )}
            </div>
          )}
        </TabPanels>
      </SurfaceBody>

      {!onOpenDiff && localDiffEvent && (
        <MemoryDiffOverlay
          event={localDiffEvent}
          path={page.path}
          open={localDiffOpen}
          onOpenChange={setLocalDiffOpen}
          onExitComplete={() => setLocalDiffEvent(null)}
        />
      )}
    </>
  );
}

function OutgoingLinkRow({
  path,
  title,
  disabled,
  onOpen
}: {
  readonly path: string | null | undefined;
  readonly title: string;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const preview = usePreview(path ? { kind: "memory", path } : undefined, {
    label: title,
    side: "inline"
  });
  return (
    <>
      <ReferenceRow
        label={title}
        metadata={path ? parentDir(path) || "pages" : "unresolved"}
        disabled={disabled}
        trigger={preview.triggerProps}
        onClick={onOpen}
      />
      {preview.card}
    </>
  );
}
