import { useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { ArrowUpRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { MotionMark } from "@/components/ui/MotionMark";
import { SiteMark } from "@/components/ui/SiteMark";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { useBrowserPreview } from "@/hooks/useBrowserPreview";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { after } from "@/lib/dom/schedule";
import { browserBridge } from "@/lib/desktop/bridge";
import { siteHost } from "@/lib/browser/siteHost";
import { EXIT_FAST, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import { PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { tabStatus } from "@/domain/browser/openPages";
import { BrowserTabMark, HostLabel } from "@/components/domain/BrowserTabMenu";
import {
  browserPreviewGroups,
  reconcilePreviewSelection,
  previewTarget,
  EMPTY_PREVIEW_SELECTION
} from "../lib/previewSelection";

const EXPANDED_WIDTH = 292;
const CAPSULE_HEIGHT = 38;
const STAGE_HEIGHT = 168;
const STAGE_WIDTH = EXPANDED_WIDTH - 12;
const HOVER_OPEN_MS = 120;
const HOVER_CLOSE_MS = 220;

let dismissedEpisode: string | null = null;
const NO_SESSIONS: readonly never[] = [];

export type BrowserPreviewPosition = PreviewPosition;

function coverPoint({
  x,
  y,
  pageWidth,
  pageHeight,
  frameWidth,
  frameHeight
}: {
  x: number;
  y: number;
  pageWidth: number;
  pageHeight: number;
  frameWidth: number;
  frameHeight: number;
}): { x: number; y: number } {
  if (pageWidth <= 0 || pageHeight <= 0) return { x: 0, y: 0 };
  const scale = Math.max(frameWidth / pageWidth, frameHeight / pageHeight);
  const offsetX = (frameWidth - pageWidth * scale) / 2;
  const offsetY = (frameHeight - pageHeight * scale) / 2;
  return { x: x * scale + offsetX, y: y * scale + offsetY };
}

export function BrowserBackgroundPreview({
  tabs,
  position,
  onPositionChange,
  onOpen
}: {
  tabs: BrowserTab[];
  position: BrowserPreviewPosition | null;
  onPositionChange: (position: BrowserPreviewPosition | null) => void;
  onOpen: (tabRef: string) => void;
}): React.JSX.Element | null {
  const reducedMotion = useReducedMotionConfig();
  const sessionTabs = tabs.some((page) => page.session_ref !== null);
  const sessions = useStore((state) => (sessionTabs ? state.sessions : NO_SESSIONS));
  const agents = useStore((state) => (sessionTabs ? state.backgroundAgents.rows : undefined));
  const running = useStore((state) => state.running);
  const currentRunId = useStore((state) => state.currentRunId);
  const engagedTabs = useRunEngaged("browser");
  const liveEngaged = running ? engagedTabs : undefined;
  const agentSessionIds = useMemo(
    () =>
      new Set(
        Object.values(agents ?? {}).flatMap((agent) =>
          agent.childSessionId ? [agent.childSessionId] : []
        )
      ),
    [agents]
  );
  const groups = useMemo(
    () => browserPreviewGroups({ tabs, sessions, agentSessionIds, engagedTabRefs: liveEngaged }),
    [tabs, sessions, agentSessionIds, liveEngaged]
  );
  const [selection, setSelection] = useState(EMPTY_PREVIEW_SELECTION);
  const reconciled = reconcilePreviewSelection({ selection, groups });
  if (reconciled !== selection) setSelection(reconciled);
  const target = previewTarget({ selection: reconciled, groups });
  const selectedGroup = groups.find((group) => group.id === reconciled.owner?.id);
  const selectedPages = reconciled.pages.find((page) => page.ownerId === selectedGroup?.id);
  const pages = (selectedPages?.order ?? []).flatMap(
    (ref) => selectedGroup?.tabs.filter((page) => page.tab_ref === ref) ?? []
  );
  const orderedGroups = reconciled.pages.flatMap((page) => {
    const group = groups.find((item) => item.id === page.ownerId);
    if (group === undefined) return [];
    const first = group.tabs.find((item) => item.tab_ref === page.order[0]);
    return [{ ...group, name: group.name || first?.title || siteHost(first?.url ?? "") }];
  });

  const [visible, setVisible] = useState(false);
  const [lingering, setLingering] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(() => dismissedEpisode);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(CAPSULE_HEIGHT);
  const hoverTimer = useRef<(() => void) | null>(null);

  const expanded = hovered || pinned;
  const hasFooter = pages.length > 1 || orderedGroups.length > 1;
  const estimatedExpandedHeight = CAPSULE_HEIGHT + STAGE_HEIGHT + 16 + (hasFooter ? 28 : 0);
  const { currentPosition, dragging, handlers } = usePreviewPosition({
    position,
    onPositionChange,
    width: EXPANDED_WIDTH,
    height: CAPSULE_HEIGHT
  });
  const flipUp =
    expanded &&
    currentPosition.y + Math.max(measuredHeight, estimatedExpandedHeight) + 12 > window.innerHeight;
  const topPosition = flipUp
    ? Math.max(
        64,
        currentPosition.y + CAPSULE_HEIGHT - Math.max(measuredHeight, estimatedExpandedHeight)
      )
    : currentPosition.y;

  useResizeObserver(
    capsuleRef,
    () => {
      const next = capsuleRef.current?.offsetHeight;
      if (next && next > 0) setMeasuredHeight(next);
    },
    [expanded, hasFooter],
    { enabled: visible && expanded }
  );

  const episodeKey =
    currentRunId ??
    (tabs
      .filter((page) => page.agent_activity_sequence > 0)
      .map((page) => `${page.tab_ref}:${page.agent_activity_sequence}`)
      .sort()
      .join("|") ||
      null);

  const agentActive = groups.some((group) => group.lifecycle === "active");
  const postRunEngaged = !running && engagedTabs.size > 0;
  const releasedAt = tabs.reduce((latest, page) => {
    if (page.agent_activity_sequence === 0) return latest;
    const at = page.agent_released_at > 0 ? page.agent_released_at : page.agent_activity_at;
    return Math.max(latest, at);
  }, 0);

  useAfterLayout(() => {
    if (episodeKey === null || dismissed === episodeKey) {
      setVisible(false);
      setLingering(false);
      return;
    }
    if (agentActive) {
      setVisible(true);
      setLingering(false);
      return;
    }
    if (postRunEngaged) {
      setVisible(true);
      setLingering(true);
      return;
    }
    const remaining = releasedAt > 0 ? PREVIEW_EXIT_DELAY_MS - (Date.now() - releasedAt) : 0;
    if (remaining <= 0) {
      setVisible(false);
      setLingering(false);
      return;
    }
    setVisible(true);
    setLingering(true);
    return after(remaining, () => {
      setVisible(false);
      setLingering(false);
    });
  }, [episodeKey, releasedAt, agentActive, postRunEngaged, dismissed]);

  useAfterLayout(
    () => () => {
      hoverTimer.current?.();
      hoverTimer.current = null;
    },
    []
  );

  const showing = target !== undefined && visible;
  const { display, pointer } = useBrowserPreview({
    tab: target,
    tabs,
    enabled: showing && expanded
  });
  const tab = target;
  const frame =
    display !== undefined && tab !== undefined && display.tab.tab_ref === tab.tab_ref
      ? display.frame
      : undefined;

  const open = tab !== undefined && visible && episodeKey !== null;
  const tabEngaged = tab !== undefined && liveEngaged?.has(tab.tab_ref) === true;
  const status = tab ? tabStatus(tab, tabEngaged) : undefined;
  const working = status?.kind === "working";
  const userControl = tab?.ownership === "user";
  const pageIndex = tab
    ? Math.max(1, pages.findIndex((item) => item.tab_ref === tab.tab_ref) + 1)
    : 1;

  const enterHover = () => {
    hoverTimer.current?.();
    hoverTimer.current = after(HOVER_OPEN_MS, () => setHovered(true));
  };
  const leaveHover = () => {
    hoverTimer.current?.();
    hoverTimer.current = after(HOVER_CLOSE_MS, () => setHovered(false));
  };
  const dismiss = () => {
    dismissedEpisode = episodeKey;
    setDismissed(episodeKey);
    setVisible(false);
    setPinned(false);
    setHovered(false);
  };

  return (
    <AnimatePresence initial={false}>
      {open && tab && episodeKey ? (
        <motion.div
          ref={capsuleRef}
          key="browser-capsule"
          className="browser-capsule"
          style={{
            left: currentPosition.x,
            top: topPosition,
            width: expanded ? EXPANDED_WIDTH : undefined
          }}
          data-expanded={expanded ? "true" : undefined}
          data-flip={flipUp ? "up" : undefined}
          data-lingering={lingering ? "true" : undefined}
          data-dragging={dragging ? "true" : undefined}
          data-owner={tab.ownership}
          role="group"
          tabIndex={0}
          aria-label="Background browser activity"
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          {...handlers}
          onPointerEnter={enterHover}
          onPointerLeave={leaveHover}
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: lingering ? 0.55 : 1, y: 0 }}
          exit={{
            opacity: 0,
            transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST
          }}
          transition={reducedMotion ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
        >
          <div className="browser-capsule__bar">
            <Button
              variant="bare"
              data-drag-surface="true"
              className="browser-capsule__summary"
              aria-label={tab.title || siteHost(tab.url)}
              aria-expanded={expanded}
              onClick={() => setPinned((was) => !was)}
            >
              {lingering ? (
                <SiteMark url={tab.url} favicon={tab.favicon_url} />
              ) : (
                <BrowserTabMark tab={tab} engaged={tabEngaged} />
              )}
              <HostLabel
                host={siteHost(tab.url) || tab.title || "Browser"}
                working={working && !lingering}
                className="browser-capsule__host"
              />
            </Button>
            {pages.length > 1 && !userControl && (
              <span className="browser-capsule__count tabular-nums">
                {pageIndex}/{pages.length}
              </span>
            )}
            {userControl && (
              <Button
                variant="primary"
                size="2xs"
                onClick={() => void browserBridge().setOwnership(tab.tab_ref, "agent")}
              >
                Resume
              </Button>
            )}
            <Button
              iconOnly
              size="xs"
              shape="circle"
              iconTone="faint"
              title="Open browser"
              tooltipDisabled
              onClick={() => onOpen(tab.tab_ref)}
            >
              <ArrowUpRight aria-hidden size={ICON.XS} />
            </Button>
            {expanded && (
              <CloseButton
                iconOnly
                size="xs"
                shape="circle"
                iconTone="faint"
                title="Hide preview"
                tooltipDisabled
                onClick={dismiss}
              />
            )}
          </div>

          {expanded && (
            <>
              <Button
                variant="bare"
                data-drag-surface="true"
                className="browser-capsule__stage"
                aria-label={`Open ${tab.title || siteHost(tab.url)}`}
                onClick={() => onOpen(tab.tab_ref)}
              >
                {frame ? (
                  <img src={frame.src} alt="" draggable={false} />
                ) : (
                  <span className="browser-capsule__pending" aria-hidden>
                    <span className="browser-capsule__skeleton-title" />
                    <span className="browser-capsule__skeleton-line" />
                    <span className="browser-capsule__skeleton-line browser-capsule__skeleton-line--short" />
                  </span>
                )}
                {frame &&
                  pointer &&
                  (() => {
                    const mapped = coverPoint({
                      x: pointer.x,
                      y: pointer.y,
                      pageWidth: frame.pageWidth,
                      pageHeight: frame.pageHeight,
                      frameWidth: STAGE_WIDTH,
                      frameHeight: STAGE_HEIGHT
                    });
                    return (
                      <AgentCursor
                        key={tab.tab_ref}
                        x={mapped.x}
                        y={mapped.y}
                        frame={{ width: STAGE_WIDTH, height: STAGE_HEIGHT }}
                      />
                    );
                  })()}
              </Button>

              {hasFooter && (
                <div className="browser-capsule__foot">
                  {orderedGroups.length > 1 ? (
                    <div
                      className="browser-capsule__sessions"
                      role="group"
                      aria-label="Browser tasks"
                    >
                      {orderedGroups.map((group) => (
                        <Button
                          key={group.id}
                          variant="bare"
                          aria-pressed={group.id === selectedGroup?.id}
                          className="browser-capsule__task"
                          onClick={() =>
                            setSelection({ ...reconciled, owner: { id: group.id, mode: "chosen" } })
                          }
                        >
                          {group.lifecycle === "active" && (
                            <MotionMark motion="relay" size={ICON.XS} />
                          )}
                          <span className="truncate">{group.name}</span>
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <div className="browser-capsule__pages" role="group" aria-label="Task pages">
                      {pages.map((item) => {
                        const page = item.title || siteHost(item.url);
                        const active = tabStatus(item).kind === "working";
                        return (
                          <Button
                            variant="bare"
                            key={item.tab_ref}
                            className="browser-capsule__page"
                            aria-current={item.tab_ref === tab.tab_ref ? "true" : undefined}
                            aria-label={active ? `${page}, Arden is using this tab` : page}
                            onClick={() =>
                              setSelection({
                                owner:
                                  selectedGroup === undefined
                                    ? reconciled.owner
                                    : { id: selectedGroup.id, mode: "chosen" },
                                pages: reconciled.pages.map((entry) =>
                                  entry.ownerId === selectedGroup?.id
                                    ? { ...entry, selectedTabRef: item.tab_ref }
                                    : entry
                                )
                              })
                            }
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
