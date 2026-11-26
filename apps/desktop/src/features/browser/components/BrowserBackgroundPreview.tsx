import { Button } from "@/components/ui/Button";
import { after } from "@/lib/dom/schedule";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { ActivityPreviewGlow, ActivityPreviewShell } from "@/components/ui/ActivityPreviewShell";
import { ActivityPreviewChip } from "@/components/ui/ActivityPreviewChip";
import { PREVIEW_CARD, PREVIEW_EXIT_DELAY_MS } from "@/lib/shell/previewCard";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useStore } from "@/stores";
import { selectWorkingSessionIds } from "@/stores/session-sets";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { readCssLength } from "@/lib/motion/boardMotion";
import { StatusMark } from "@/components/ui/StatusMark";
import { createTabs } from "@/components/ui/Tabs";
import {
  browserPreviewGroups,
  reconcilePreviewSelection,
  previewTarget,
  EMPTY_PREVIEW_SELECTION
} from "../lib/previewSelection";
import { AnimatePresence } from "motion/react";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { SiteMark } from "@/components/ui/SiteMark";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { useBrowserPreview, previewOwnerPresent } from "@/hooks/useBrowserPreview";
import { siteHost } from "@/lib/browser/siteHost";
import { shrinkImage } from "../lib/shrinkImage";
import { agentUsesTab } from "@/domain/browser/openPages";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useThrottledRun } from "@/lib/react/useTimeout";
import { BROWSER_PREVIEW_GROUP_LIFECYCLE } from "@/features/browser/lib/previewSelection";
import { BROWSER_TAB_OWNERSHIP } from "@/lib/desktop/bridgeValues";

const { Tabs: TaskTabs, Tab: TaskTab } = createTabs<string>();

const PREVIEW_WIDTH = PREVIEW_CARD.width;
const PREVIEW_HEIGHT = PREVIEW_CARD.height;
const GLOW_REFRESH_MS = 2_000;
const GLOW_WIDTH = 96;

export type BrowserPreviewPosition = PreviewPosition;

export function BrowserBackgroundPreview({
  tabs,
  turnActive,
  turnBrowserEngaged,
  position,
  onPositionChange,
  onOpen
}: {
  tabs: BrowserTab[];
  turnActive: boolean;
  turnBrowserEngaged: boolean;
  position: BrowserPreviewPosition | null;
  onPositionChange: (position: BrowserPreviewPosition | null) => void;
  onOpen: (tabRef: string) => void;
}): React.JSX.Element | null {
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const sessions = useStore((state) => state.sessions);
  const workingSessionIds = useStore(selectWorkingSessionIds);
  const agents = useStore((state) => state.backgroundAgents.rows);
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
    () => browserPreviewGroups({ tabs, sessions, workingSessionIds, agentSessionIds }),
    [tabs, sessions, workingSessionIds, agentSessionIds]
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
  const engaged = useRunEngaged("browser");
  const [visible, setVisible] = useState(false);
  const [topOverflow, setTopOverflow] = useState(0);
  const taskStrip = useCallback((strip: HTMLDivElement | null) => {
    if (strip === null) return;
    const measure = () => setTopOverflow(strip.offsetHeight + readCssLength("--space-2"));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => {
      observer.disconnect();
      setTopOverflow(0);
    };
  }, []);
  const [dismissedActivity, setDismissedActivity] = useState<string | null>(null);
  const { currentPosition, dragging, settling, handlers } = usePreviewPosition({
    position,
    onPositionChange,
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    topOverflow
  });
  const activityKey =
    tabs
      .filter((page) => page.agent_activity_sequence > 0)
      .map((page) => `${page.tab_ref}:${page.agent_activity_sequence}`)
      .sort()
      .join("|") || null;
  const agentActive = groups.some(
    (group) => group.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active
  );
  const activityAt = Math.max(...tabs.map((page) => page.agent_activity_at));
  useAfterLayout(() => {
    if (activityKey === null || activityAt === undefined || dismissedActivity === activityKey) {
      setVisible(false);
      return;
    }
    if (agentActive || (turnBrowserEngaged && turnActive)) {
      setVisible(true);
      return;
    }
    const remaining = turnBrowserEngaged
      ? PREVIEW_EXIT_DELAY_MS
      : PREVIEW_EXIT_DELAY_MS - (Date.now() - activityAt);
    if (remaining <= 0) {
      setVisible(false);
      return;
    }
    setVisible(true);
    return after(remaining, () => setVisible(false));
  }, [activityKey, activityAt, agentActive, dismissedActivity, turnActive, turnBrowserEngaged]);

  const showing = target !== undefined && visible;
  const { display, pointer, revoked } = useBrowserPreview({ tab: target, tabs, enabled: showing });
  const tab = display?.tab ?? target;
  const frame = display?.frame;
  const tabRef = tab?.tab_ref ?? null;
  const liveTab = tabs.find((page) => page.tab_ref === tabRef);
  const currentGroup = groups.find((group) => group.tabs.some((page) => page.tab_ref === tabRef));
  const working = liveTab?.agent_active === true;
  let doing: string | undefined;
  if (liveTab?.ownership === BROWSER_TAB_OWNERSHIP.user) doing = "You have control";
  else if (working) doing = liveTab.agent_action ?? "Working";
  else if (currentGroup?.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active) doing = "Working";

  const [glow, setGlow] = useState<
    { owner: Pick<BrowserTab, "tab_ref" | "session_ref">; image: string } | undefined
  >(undefined);
  const frameSrc = frame?.src;
  const sessionRef = tab?.session_ref ?? null;
  useThrottledRun(
    (signal) => {
      if (!tabRef || !frameSrc) return;
      void shrinkImage(frameSrc, GLOW_WIDTH).then((image) => {
        if (!signal.aborted && image !== null)
          setGlow({ owner: { tab_ref: tabRef, session_ref: sessionRef }, image });
      });
    },
    presented && showing && tabRef && frameSrc ? GLOW_REFRESH_MS : null,
    [tabRef, sessionRef, frameSrc]
  );

  const open = tab !== undefined && visible && activityKey !== null;

  const permittedGlow =
    glow !== undefined && previewOwnerPresent(tabs, glow.owner) ? glow : undefined;

  if (revoked) return null;

  return (
    <>
      {permittedGlow !== undefined && (
        <AnimatePresence initial={false}>
          {open && (
            <ActivityPreviewGlow
              key="browser-glow"
              src={permittedGlow.image}
              active={working}
              settling={settling}
              style={{
                left: currentPosition.x,
                top: currentPosition.y,
                width: PREVIEW_WIDTH,
                height: PREVIEW_HEIGHT
              }}
            />
          )}
        </AnimatePresence>
      )}
      <AnimatePresence initial={false}>
        {open && tab && activityKey ? (
          <ActivityPreviewShell
            ariaLabel="Background browser activity"
            key="browser-preview"
            style={{
              left: currentPosition.x,
              top: currentPosition.y,
              width: PREVIEW_WIDTH,
              height: PREVIEW_HEIGHT
            }}
            active={working}
            dragging={dragging}
            settling={settling}
            dragHandlers={handlers}
            owner={tab.ownership}
          >
            {orderedGroups.length > 1 && (
              <div ref={taskStrip} className="browser-preview__tasks">
                <EdgeScroll horizontal look={EDGE_SCROLL_LOOK.tabStrip}>
                  <TaskTabs
                    label="Browser tasks"
                    variant="pill"
                    overflow="scroll-capped"
                    value={selectedGroup?.id ?? ""}
                    onChange={(id) =>
                      setSelection({ ...reconciled, owner: { id, mode: "chosen" } })
                    }
                  >
                    {orderedGroups.map((group) => (
                      <TaskTab
                        key={group.id}
                        value={group.id}
                        title={group.name}
                        label={group.name}
                        lead={
                          <StatusMark
                            kind="dot"
                            tone={
                              group.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active
                                ? "ink"
                                : "quiet"
                            }
                          />
                        }
                      />
                    ))}
                  </TaskTabs>
                </EdgeScroll>
              </div>
            )}
            <div className="browser-preview__page" aria-hidden>
              {frame && <img src={frame.src} alt="" draggable={false} />}
              {frame && pointer && (
                <AgentCursor
                  key={tab.tab_ref}
                  x={(pointer.x * PREVIEW_WIDTH) / frame.pageWidth}
                  y={(pointer.y * PREVIEW_WIDTH) / frame.pageWidth}
                  frame={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}
                />
              )}
            </div>

            <div className="browser-preview__tray-row">
              <div className="browser-preview__tray">
                <EdgeScroll
                  horizontal
                  look={EDGE_SCROLL_LOOK.tabStrip}
                  role="group"
                  aria-label="Task pages"
                >
                  {pages.map((item) => {
                    const page = item.title || siteHost(item.url);
                    const agent =
                      selectedGroup?.lifecycle === BROWSER_PREVIEW_GROUP_LIFECYCLE.active &&
                      agentUsesTab(item, engaged);
                    return (
                      <Button
                        variant="bare"
                        key={item.tab_ref}
                        className="browser-preview__tab"
                        data-hit="24"
                        aria-current={item.tab_ref === tab.tab_ref ? "true" : undefined}
                        title={page}
                        aria-label={agent ? `${page}, Arden is using this tab` : page}
                        onClick={() =>
                          setSelection({
                            owner:
                              selectedGroup === undefined
                                ? reconciled.owner
                                : { id: selectedGroup.id, mode: "chosen" },
                            pages: reconciled.pages.map((page) =>
                              page.ownerId === selectedGroup?.id
                                ? { ...page, selectedTabRef: item.tab_ref }
                                : page
                            )
                          })
                        }
                      >
                        <SiteMark url={item.url} favicon={item.favicon_url} agent={agent} />
                      </Button>
                    );
                  })}
                </EdgeScroll>
              </div>
              <Button
                variant="bare"
                className="browser-preview__act"
                title="Hide the preview"
                aria-label="Hide the preview"
                onClick={() => {
                  setDismissedActivity(activityKey);
                  setVisible(false);
                }}
              >
                <X aria-hidden size={ICON.XS} />
              </Button>
            </div>

            {frame === undefined && (
              <span className="browser-preview__first">Preparing preview…</span>
            )}

            <ActivityPreviewChip
              mark={<SiteMark url={tab.url} favicon={tab.favicon_url} />}
              name={siteHost(tab.url)}
              doing={doing}
              title={tab.title || undefined}
              actions={[{ label: "Open", onClick: () => onOpen(tab.tab_ref) }]}
            />
          </ActivityPreviewShell>
        ) : null}
      </AnimatePresence>
    </>
  );
}
