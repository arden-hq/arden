import {
  WIKI_CHAT_NAME,
  WIKI_CHAT_SOURCE,
  WIKI_CHAT_SPACE,
  WIKI_CHAT_SUMMARY
} from "@arden-hq/protocol/wiki";
import { upperFirst } from "@arden-hq/std/text";
import { useMemo, useRef, useState } from "react";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { usePreview } from "@/components/domain/preview/usePreview";
import { MessageCircle } from "@/components/icons";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import {
  HistoryRow,
  HistoryRows,
  ReferenceList,
  ReferenceRow
} from "@/components/layout/ReferenceList";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton } from "@/components/ui/Skeleton";
import { TabPanels } from "@/components/ui/TabPanels";
import { createTabs } from "@/components/ui/Tabs";
import { useTabDirection } from "@/components/ui/useTabDirection";
import { chatPlaceLine } from "@/domain/chat/chatPlace";
import { useActorWords } from "@/features/memory/hooks/useActorWords";
import type { MemoryInspectorPane } from "@/features/memory/hooks/useMemoryInspector";
import {
  pageEditStat,
  parentDir,
  stem,
  type MemoryArtifactDetail,
  type MemoryLink,
  type PageEditEvent,
  type PageEditHistory,
  type PageLinks
} from "@/features/memory/lib/memoryModel";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { LOAD_PHASE, loadView } from "@/lib/data/loadView";
import { formatMessageTime } from "@/lib/format/format";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { ICON } from "@/lib/theme/icons";

const PANE_ORDER: readonly MemoryInspectorPane[] = ["links", "activity"];
type LinkDirection = "chats" | "outgoing" | "incoming";
const LINK_ORDER: readonly LinkDirection[] = ["outgoing", "incoming", "chats"];
const { Tabs, Tab } = createTabs<LinkDirection>();
const ACTIVITY_PREVIEW = 8;
const savedDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function LinkPreviewRow({
  path,
  title,
  metadata,
  citations,
  disabled,
  onOpen
}: {
  readonly path: string | null | undefined;
  readonly title: string;
  readonly metadata?: string | undefined;
  readonly citations?: { link: string; mention: string }[] | undefined;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const preview = usePreview(path ? { kind: "memory", path } : undefined, {
    label: title,
    side: "inline",
    ...(citations ? { citations } : {})
  });
  return (
    <>
      <ReferenceRow
        label={title}
        metadata={metadata}
        disabled={disabled}
        trigger={preview.triggerProps}
        onClick={onOpen}
      />
      {preview.card}
    </>
  );
}

export interface MemoryInspectorProps {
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
  onOpenDiff: (event: PageEditEvent, trigger: HTMLButtonElement) => void;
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
  pane
}: MemoryInspectorProps & { pane: MemoryInspectorPane; onClose: () => void }): React.JSX.Element {
  const contentRef = useRef<HTMLDivElement>(null);
  const actorWords = useActorWords();
  const [linkDirection, setLinkDirection] = useState<LinkDirection>("outgoing");
  const [activityExpanded, setActivityExpanded] = useState(false);
  const paneDirection = useTabDirection(PANE_ORDER, pane);
  const linkMotion = useTabDirection(LINK_ORDER, linkDirection);

  if (useDepsChanged([page.path])) {
    setLinkDirection("outgoing");
    setActivityExpanded(false);
  }

  const outgoing = useMemo(() => {
    const seen = new Set<string>();
    return (links?.outgoing ?? []).filter((l) => {
      const k = l.resolvedPath ?? l.target;
      return !seen.has(k) && Boolean(seen.add(k));
    });
  }, [links]);

  const backlinkGroups = useMemo(() => {
    const groups = new Map<string, MemoryLink[]>();
    for (const l of links?.backlinks ?? []) {
      const list = groups.get(l.sourcePath);
      if (list) list.push(l);
      else groups.set(l.sourcePath, [l]);
    }
    return [...groups];
  }, [links]);

  const cameFrom = links?.cameFrom ?? [];
  const events = useMemo(
    () => [...(history?.events ?? [])].sort((a, b) => b.sequence - a.sequence),
    [history]
  );
  const visibleEvents = activityExpanded ? events : events.slice(0, ACTIVITY_PREVIEW);
  const historyView = loadView({
    error: Boolean(historyError),
    loading: historyLoading && !history,
    empty: events.length === 0
  });

  return (
    <>
      <SurfaceHead
        title={
          pane === "activity" ? <BlurSwap swapKey={pane}>{upperFirst(pane)}</BlurSwap> : undefined
        }
        nav={
          pane === "links" ? (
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
          {pane === "links" &&
            (() => {
              if (linkError) {
                return (
                  <ListState>
                    <InlineError onRetry={onRetryLinks}>{linkError}</InlineError>
                  </ListState>
                );
              }
              if (linksLoading && !links) {
                return (
                  <ListState>
                    <Skeleton height="2rem" />
                  </ListState>
                );
              }
              return (
                <TabPanels value={linkDirection} direction={linkMotion}>
                  {linkDirection === "outgoing" && (
                    <ReferenceList>
                      {outgoing.length === 0 && <EmptyLine>No outgoing links.</EmptyLine>}
                      {outgoing.map((link) => {
                        const path = link.resolvedPath;
                        return (
                          <LinkPreviewRow
                            key={path ?? link.target}
                            path={path}
                            title={
                              link.display ||
                              (path ? (titleForPath(path) ?? stem(path)) : link.target)
                            }
                            metadata={path ? parentDir(path) || "pages" : "unresolved"}
                            disabled={navigationDisabled || !path}
                            onOpen={() => path && onNavigate(path, link.heading)}
                          />
                        );
                      })}
                    </ReferenceList>
                  )}
                  {linkDirection === "chats" && (
                    <div>
                      {cameFrom.length === 0 ? (
                        <ListState>
                          <EmptyLine>No chats yet.</EmptyLine>
                        </ListState>
                      ) : (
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
                                name:
                                  chat.name.kind === WIKI_CHAT_NAME.named ? chat.name.name : null,
                                spaceName:
                                  chat.space.kind === WIKI_CHAT_SPACE.space
                                    ? chat.space.name
                                    : null,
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
                  {linkDirection === "incoming" && (
                    <ReferenceList>
                      {backlinkGroups.length === 0 && <EmptyLine>No incoming links.</EmptyLine>}
                      {backlinkGroups.map(([sourcePath, group]) => (
                        <LinkPreviewRow
                          key={sourcePath}
                          path={sourcePath}
                          title={titleForPath(sourcePath) ?? stem(sourcePath)}
                          citations={group
                            .slice(0, 2)
                            .map((l) => ({ link: l.context, mention: l.display }))}
                          disabled={navigationDisabled}
                          onOpen={() => onNavigate(sourcePath, null)}
                        />
                      ))}
                    </ReferenceList>
                  )}
                </TabPanels>
              );
            })()}

          {pane === "activity" && (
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
                          onToggle: () => setActivityExpanded((v) => !v)
                        }
                      : undefined
                  }
                >
                  {visibleEvents.map((event) => (
                    <HistoryRow
                      key={event.id}
                      time={formatMessageTime(Date.parse(event.occurredAt))}
                      actor={actorWords(event.actor)}
                      stat={pageEditStat(event)}
                      onOpen={(trigger) => onOpenDiff(event, trigger)}
                    />
                  ))}
                </HistoryRows>
              )}
            </div>
          )}
        </TabPanels>
      </SurfaceBody>
    </>
  );
}
