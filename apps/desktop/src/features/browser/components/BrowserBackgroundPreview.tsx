import { useMemo, useState } from "react";
import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { Button } from "@/components/ui/Button";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { SiteMark } from "@/components/ui/SiteMark";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { useBrowserPreview } from "@/hooks/useBrowserPreview";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { after } from "@/lib/dom/schedule";
import { siteHost } from "@/lib/browser/siteHost";
import { EXIT_FAST, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import { PREVIEW_CARD, PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { useStore } from "@/stores";
import { tabStatus } from "@/domain/browser/openPages";
import { BrowserTabMark } from "@/components/domain/BrowserTabMenu";
import {
  browserPreviewGroups,
  reconcilePreviewSelection,
  previewTarget,
  EMPTY_PREVIEW_SELECTION
} from "../lib/previewSelection";

const CARD_WIDTH = PREVIEW_CARD.width;
const CARD_HEIGHT = 210;

export type BrowserPreviewPosition = PreviewPosition;

function shortVerb(action: string | null | undefined): string | null {
  if (!action) return null;
  const word = action.trim().split(/\s+/)[0];
  return word && word.length > 0 ? word : null;
}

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
  const sessions = useStore((state) => state.sessions);
  const agents = useStore((state) => state.backgroundAgents.rows);
  const running = useStore((state) => state.running);
  const currentRunId = useStore((state) => state.currentRunId);
  const engagedTabs = useRunEngaged("browser");
  const liveEngaged = running ? engagedTabs : undefined;
  const agentSessionIds = useMemo(
    () =>
      new Set(
        Object.values(agents).flatMap((agent) =>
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
    return group === undefined ? [] : [group];
  });

  const [visible, setVisible] = useState(false);
  const [lingering, setLingering] = useState(false);

  const { currentPosition, dragging, handlers } = usePreviewPosition({
    position,
    onPositionChange,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    anchor: "bottom-right"
  });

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
    if (episodeKey === null) {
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
  }, [episodeKey, releasedAt, agentActive, postRunEngaged]);

  const showing = target !== undefined && visible;
  const { display, pointer } = useBrowserPreview({
    tab: target,
    tabs,
    enabled: showing
  });
  const tab = target;
  const frame =
    display !== undefined && tab !== undefined && display.tab.tab_ref === tab.tab_ref
      ? display.frame
      : undefined;

  const open = tab !== undefined && visible && episodeKey !== null;
  const tabEngaged = tab !== undefined && liveEngaged?.has(tab.tab_ref) === true;
  const status = tab ? tabStatus(tab, tabEngaged) : undefined;
  const working = status?.kind === "working" && !lingering;
  const userControl = tab?.ownership === "user";
  const hasTitle = Boolean(tab?.title && tab.title !== "New tab" && tab.title !== "about:blank");
  const heading = hasTitle ? tab?.title : siteHost(tab?.url ?? "") || "Browser";
  const multiSession = orderedGroups.length > 1;
  const indicators = multiSession
    ? orderedGroups.map((group) => ({
        key: group.id,
        current: group.id === selectedGroup?.id
      }))
    : pages.map((page) => ({
        key: page.tab_ref,
        current: page.tab_ref === tab?.tab_ref
      }));
  const showIndicators = indicators.length > 1;
  const cursorVerb = shortVerb(tab?.agent_action);

  return (
    <AnimatePresence initial={false}>
      {open && tab && episodeKey ? (
        <motion.div
          key="browser-capsule"
          className="browser-capsule"
          style={{
            left: currentPosition.x,
            top: currentPosition.y,
            width: CARD_WIDTH,
            height: CARD_HEIGHT
          }}
          data-working={working ? "true" : undefined}
          data-lingering={lingering ? "true" : undefined}
          data-dragging={dragging ? "true" : undefined}
          data-owner={tab.ownership}
          role="group"
          tabIndex={0}
          aria-label="Background browser preview"
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          {...handlers}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: lingering ? 0.6 : 1, y: 0 }}
          exit={{
            opacity: 0,
            transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST
          }}
          transition={reducedMotion ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
        >
          <Button
            variant="bare"
            data-drag-surface="true"
            className="browser-capsule__card"
            aria-label="Open browser"
            onClick={() => onOpen(tab.tab_ref)}
          >
            <span className="browser-capsule__stage">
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
                working &&
                (() => {
                  const mapped = coverPoint({
                    x: pointer.x,
                    y: pointer.y,
                    pageWidth: frame.pageWidth,
                    pageHeight: frame.pageHeight,
                    frameWidth: CARD_WIDTH,
                    frameHeight: CARD_HEIGHT
                  });
                  return (
                    <AgentCursor
                      key={tab.tab_ref}
                      x={mapped.x}
                      y={mapped.y}
                      frame={{ width: CARD_WIDTH, height: CARD_HEIGHT }}
                      label={cursorVerb}
                    />
                  );
                })()}
            </span>

            <span className="browser-capsule__bar">
              {lingering || userControl ? (
                <SiteMark url={tab.url} favicon={tab.favicon_url} />
              ) : (
                <BrowserTabMark tab={tab} engaged={tabEngaged} />
              )}
              <span
                className={clsx(
                  "browser-capsule__title",
                  !hasTitle && "browser-capsule__title--muted"
                )}
              >
                {heading}
              </span>
            </span>

            {showIndicators && (
              <span className="browser-capsule__pages" aria-hidden>
                {indicators.map((item) => (
                  <span
                    key={item.key}
                    className="browser-capsule__page"
                    data-current={item.current ? "true" : undefined}
                  />
                ))}
              </span>
            )}
          </Button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
