import { useMemo, useState } from "react";
import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { Button } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { SiteMark } from "@/components/ui/SiteMark";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { coverPoint, useBrowserPreview } from "@/hooks/useBrowserPreview";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { after } from "@/lib/dom/schedule";
import { browserBridge } from "@/lib/desktop/bridge";
import { siteHost } from "@/lib/browser/siteHost";
import { EXIT_FAST, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import { PREVIEW_CARD, PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { useStore } from "@/stores";
import { tabStatus, type BrowserTabStatus } from "@/domain/browser/openPages";
import { BrowserTabMark } from "@/components/domain/BrowserTabMenu";
import {
  browserPreviewGroups,
  reconcilePreviewSelection,
  previewTarget,
  EMPTY_PREVIEW_SELECTION
} from "../lib/previewSelection";

const CARD_WIDTH = PREVIEW_CARD.width;
const CARD_HEIGHT = 210;

type DismissedPreview =
  | { readonly kind: "run"; readonly runId: string; readonly activityKey: string | null }
  | { readonly kind: "activity"; readonly activityKey: string };

let dismissedEpisode: DismissedPreview | null = null;

function dismissedPreviewFor(
  currentRunId: string | null,
  activityKey: string | null
): DismissedPreview | null {
  if (currentRunId !== null) return { kind: "run", runId: currentRunId, activityKey };
  if (activityKey !== null) return { kind: "activity", activityKey };
  return null;
}

function reconcileDismissedPreview(
  dismissed: DismissedPreview | null,
  currentRunId: string | null,
  activityKey: string | null
): DismissedPreview | null {
  if (dismissed === null) return null;
  switch (dismissed.kind) {
    case "run":
      if (currentRunId === dismissed.runId) {
        return dismissed.activityKey === activityKey
          ? dismissed
          : { kind: "run", runId: dismissed.runId, activityKey };
      }
      if (currentRunId === null && activityKey !== null && activityKey === dismissed.activityKey) {
        return { kind: "activity", activityKey };
      }
      return null;
    case "activity":
      if (currentRunId === null && activityKey === dismissed.activityKey) return dismissed;
      return null;
  }
}

export type BrowserPreviewPosition = PreviewPosition;

function shortVerb(action: string | null | undefined): string | null {
  if (!action) return null;
  const word = action.trim().split(/\s+/)[0];
  return word && word.length > 0 ? word : null;
}

function statusDescription(
  status: BrowserTabStatus | undefined,
  lingering: boolean
): string | null {
  if (status === undefined) return null;
  switch (status.kind) {
    case "working":
      if (lingering) return null;
      return status.action || "Arden is browsing";
    case "loading":
      return "loading";
    case "sleeping":
      return "sleeping";
    case "error":
      return status.message;
    case "user":
      return "you have control";
    case "idle":
      return null;
  }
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
    if (group === undefined) return [];
    const groupTarget = previewTarget({
      selection: { ...reconciled, owner: { id: group.id, mode: "chosen" } },
      groups
    });
    if (groupTarget === undefined) return [];
    const first = group.tabs.find((item) => item.tab_ref === page.order[0]);
    return [
      { ...group, name: group.name || first?.title || siteHost(first?.url ?? "") || "Browser" }
    ];
  });

  const [visible, setVisible] = useState(false);
  const [lingering, setLingering] = useState(false);
  const [dismissed, setDismissed] = useState<DismissedPreview | null>(() => dismissedEpisode);

  const { currentPosition, dragging, handlers } = usePreviewPosition({
    position,
    onPositionChange,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    anchor: "bottom-right"
  });

  const activityKey =
    tabs
      .filter((page) => page.agent_activity_sequence > 0)
      .map((page) => `${page.tab_ref}:${page.agent_activity_sequence}`)
      .sort()
      .join("|") || null;
  const episodeKey = currentRunId ?? activityKey;
  const activeDismissed = reconcileDismissedPreview(dismissed, currentRunId, activityKey);

  const agentActive = groups.some((group) => group.lifecycle === "active");
  const postRunEngaged = !running && engagedTabs.size > 0;
  const releasedAt = tabs.reduce((latest, page) => {
    if (page.agent_activity_sequence === 0) return latest;
    const at = page.agent_released_at > 0 ? page.agent_released_at : page.agent_activity_at;
    return Math.max(latest, at);
  }, 0);

  useAfterLayout(() => {
    if (activeDismissed !== dismissed) {
      dismissedEpisode = activeDismissed;
      setDismissed(activeDismissed);
    }
    if (episodeKey === null || activeDismissed !== null) {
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
  }, [episodeKey, releasedAt, agentActive, postRunEngaged, dismissed, activeDismissed]);

  const showing = target !== undefined && visible && activeDismissed === null;
  const { canvasRef, hasFrame, frameSize, pointer } = useBrowserPreview({
    tab: target,
    tabs,
    enabled: showing,
    frameWidth: CARD_WIDTH,
    frameHeight: CARD_HEIGHT
  });
  const tab = target;

  const open = tab !== undefined && visible && episodeKey !== null && activeDismissed === null;
  const tabEngaged = tab !== undefined && liveEngaged?.has(tab.tab_ref) === true;
  const status = tab ? tabStatus(tab, tabEngaged) : undefined;
  const working = status?.kind === "working" && !lingering;
  const userControl = tab?.ownership === "user";
  const hasTitle = Boolean(tab?.title && tab.title !== "New tab" && tab.title !== "about:blank");
  const heading = (hasTitle ? tab?.title : siteHost(tab?.url ?? "")) || "Browser";
  const statusText = statusDescription(status, lingering);
  const cardLabel = statusText ? `Open ${heading}, ${statusText}` : `Open ${heading}`;
  const multiSession = orderedGroups.length > 1;
  const indicators = multiSession
    ? orderedGroups.map((group) => ({
        key: group.id,
        current: group.id === selectedGroup?.id,
        label: group.lifecycle === "active" ? `${group.name}, active` : group.name,
        select: () => setSelection({ ...reconciled, owner: { id: group.id, mode: "chosen" } })
      }))
    : pages.map((page) => {
        const label = page.title || siteHost(page.url) || "Page";
        const active = tabStatus(page, liveEngaged?.has(page.tab_ref) === true).kind === "working";
        return {
          key: page.tab_ref,
          current: page.tab_ref === tab?.tab_ref,
          label: active ? `${label}, Arden is using this tab` : label,
          select: () =>
            setSelection({
              owner:
                selectedGroup === undefined
                  ? reconciled.owner
                  : { id: selectedGroup.id, mode: "chosen" },
              pages: reconciled.pages.map((entry) =>
                entry.ownerId === selectedGroup?.id
                  ? { ...entry, selectedTabRef: page.tab_ref }
                  : entry
              )
            })
        };
      });
  const showIndicators = indicators.length > 1;
  const cursorVerb = shortVerb(tab?.agent_action);

  const dismiss = () => {
    const nextDismissed = dismissedPreviewFor(currentRunId, activityKey);
    dismissedEpisode = nextDismissed;
    setDismissed(nextDismissed);
    setVisible(false);
    setLingering(false);
  };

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
            aria-label={cardLabel}
            onClick={() => onOpen(tab.tab_ref)}
          >
            <span className="browser-capsule__stage">
              <canvas ref={canvasRef} className="browser-capsule__canvas" aria-hidden />
              {!hasFrame && (
                <span className="browser-capsule__pending" aria-hidden>
                  <span className="browser-capsule__skeleton-title" />
                  <span className="browser-capsule__skeleton-line" />
                  <span className="browser-capsule__skeleton-line browser-capsule__skeleton-line--short" />
                </span>
              )}
              {frameSize &&
                pointer &&
                working &&
                (() => {
                  const mapped = coverPoint({
                    x: pointer.x,
                    y: pointer.y,
                    pageWidth: frameSize.pageWidth,
                    pageHeight: frameSize.pageHeight,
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
          </Button>

          <div className="browser-capsule__bar">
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
            <div className="browser-capsule__actions">
              {userControl && (
                <Button
                  variant="primary"
                  size="2xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    void browserBridge().setOwnership(tab.tab_ref, "agent");
                  }}
                >
                  Resume
                </Button>
              )}
              <CloseButton
                iconOnly
                size="2xs"
                shape="circle"
                iconTone="faint"
                className="browser-capsule__close"
                label="Hide preview"
                title="Hide preview"
                tooltipDisabled
                onClick={(event) => {
                  event.stopPropagation();
                  dismiss();
                }}
              />
            </div>
          </div>

          {showIndicators && (
            <div
              className="browser-capsule__pages"
              role="group"
              aria-label={multiSession ? "Browser tasks" : "Task pages"}
            >
              {indicators.map((item) => (
                <Button
                  variant="bare"
                  key={item.key}
                  className="browser-capsule__page"
                  aria-label={item.label}
                  aria-pressed={multiSession ? item.current : undefined}
                  aria-current={!multiSession && item.current ? "true" : undefined}
                  data-current={item.current ? "true" : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    item.select();
                  }}
                />
              ))}
            </div>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
