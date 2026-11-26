import { TOOLBAR_CHROME } from "@/components/ui/ToolbarValues";
import { useOncePerFrame } from "@/lib/react/useFrames";
import type { MenuEntry } from "@/lib/menu/model";
import { Toolbar } from "@/components/ui/Toolbar";
import { browserBridge, linksBridge } from "@/lib/desktop/bridge";
import { useCallback, useRef, useState, type ReactNode, type FormEvent } from "react";
import clsx from "clsx";
import {
  ArrowLeft,
  ArrowRight,
  Maximize2,
  Minimize2,
  Monitor,
  MoreHorizontal,
  Plus,
  RefreshCw,
  UserAdd01,
  X,
  Zap
} from "@/components/icons";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { copyText } from "@/lib/desktop/clipboard";
import { DocumentTabs } from "@/components/ui/DocumentTabs";
import { StatusMark } from "@/components/ui/StatusMark";
import { Button } from "@/components/ui/Button";
import { IconSwap } from "@/components/ui/IconSwap";
import { RightPanelResizeHandle } from "@/components/workspace/RightPanelResizeHandle";
import { publishViewportRect } from "../lib/viewportRect";
import { usePaneStill } from "../lib/usePaneStill";
import { addressTarget } from "../lib/addressInput";
import {
  clearAddressFocus,
  openTabForTyping,
  usePendingAddressFocus
} from "@/lib/browser/addressFocus";
import { SiteMark } from "@/components/ui/SiteMark";
import { ICON } from "@/lib/theme/icons";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { SitePermissionPrompt } from "./SitePermissionPrompt";
import { agentUsesTab } from "@/domain/browser/openPages";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useMutationObserver, useResizeObserver } from "@/lib/react/observeLayout";
import { useOnMount } from "@/lib/react/useOnMount";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { BROWSER_TAB_OWNERSHIP } from "@/lib/desktop/bridgeValues";

function selectedTab(state: BrowserState): BrowserTab | null {
  return state.tabs.find((tab) => tab.selected) ?? state.tabs[0] ?? null;
}

export function BrowserPane({
  renderProcedures,
  state,
  expanded,
  hidden,
  sidebarHidden,
  sidebarDock,
  autoScale,
  onAutoScaleChange,
  onExpandedChange,
  onClose
}: {
  renderProcedures: (input: { onClose: () => void }) => ReactNode;
  state: BrowserState;
  expanded: boolean;
  hidden: boolean;
  sidebarHidden: boolean;
  sidebarDock: "left" | "right";
  autoScale: boolean;
  onAutoScaleChange: (enabled: boolean) => void;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
}): React.JSX.Element | null {
  const tab = selectedTab(state);
  const engaged = useRunEngaged("browser");
  const paneRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(tab?.url ?? "");
  const addressRef = useRef<HTMLInputElement>(null);
  const pendingFocus = usePendingAddressFocus();
  const [proceduresOpen, setProceduresOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<(ContextMenuPosition & { tabRef: string }) | null>(null);
  const [actionsMenu, setActionsMenu] = useState<MenuAt | null>(null);
  const tabChanged = useDepsChanged([tab?.tab_ref, tab?.url]);
  if (tabChanged) setAddress(tab?.url ?? "");

  const tabRef = tab?.tab_ref ?? null;
  const still = usePaneStill({
    box: paneRef,
    tabRef,
    hidden,
    loading: tab?.loading ?? false,
    url: tab?.url ?? ""
  });
  const syncSurface = useCallback(() => {
    const node = pageRef.current;
    const rect = node?.getBoundingClientRect();
    if (!node || !rect || rect.width < 1 || rect.height < 1) return;
    if (tabRef) {
      const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius);
      publishViewportRect("pane", {
        tabRef,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        radius: Number.isFinite(radius) ? radius : 0
      });
    }
  }, [tabRef]);

  const surfaceFrame = useOncePerFrame(syncSurface);
  const scheduleSurface = surfaceFrame.request;
  const placing = !hidden && tabRef !== null;
  const surfaceDeps = [expanded, hidden, syncSurface, tabRef];
  useAfterLayout(() => {
    if (!placing) publishViewportRect("pane", null);
    if (!placing || !pageRef.current) return;
    scheduleSurface();
    return surfaceFrame.cancel;
  }, surfaceDeps);
  useResizeObserver(pageRef, scheduleSurface, surfaceDeps, {
    enabled: placing,
    beforePaint: true
  });
  useMutationObserver(
    () => (pageRef.current ? [document.documentElement] : []),
    scheduleSurface,
    { attributes: true, attributeFilter: ["data-corners"] },
    surfaceDeps,
    { enabled: placing, beforePaint: true }
  );
  useEventListener(window, "resize", scheduleSurface, {
    enabled: placing,
    beforePaint: true
  });
  useOnMount(() => () => publishViewportRect("pane", null));

  useFocusWhen(
    !hidden && pendingFocus !== undefined && pendingFocus === tab?.tab_ref,
    () => {
      const input = addressRef.current;
      if (!input) return;
      clearAddressFocus();
      input.focus();
      input.select();
    },
    { restartOn: [pendingFocus] }
  );

  const navigate = (event: FormEvent) => {
    event.preventDefault();
    const target = addressTarget(address);
    if (!tab || target === undefined) return;
    void browserBridge().navigate(tab.tab_ref, target);
  };

  const toggleOwnership = () => {
    if (!tab) return;
    void browserBridge().setOwnership(
      tab.tab_ref,
      tab.ownership === BROWSER_TAB_OWNERSHIP.agent ? "user" : "agent"
    );
  };

  if (!tab) return null;
  const takeoverLabel =
    tab.ownership === BROWSER_TAB_OWNERSHIP.user ? "Resume agent" : "Take control";
  const fitPage = () => onAutoScaleChange(!autoScale);
  const showProcedures = () => setProceduresOpen(true);
  const newTab = () => void openTabForTyping({ profile_ref: tab.profile_ref });
  const toggleExpanded = () => onExpandedChange(!expanded);
  const actions: MenuEntry[] = [
    { id: "fit", label: "Fit page to pane", run: fitPage },
    { id: "procedures", label: "Browser procedures", run: showProcedures },
    { id: "new-tab", label: "New tab", run: newTab },
    {
      id: "expand",
      label: expanded ? "Restore browser pane" : "Expand browser",
      run: toggleExpanded
    },
    { id: "hide", label: "Hide browser pane", run: onClose }
  ];

  return (
    <>
      <aside
        ref={paneRef}
        className={clsx(
          "browser-pane surface-panel",
          expanded && "browser-pane--expanded",
          hidden && "browser-pane--hidden",
          sidebarHidden && "browser-pane--sidebar-hidden"
        )}
        aria-label="Browser"
        data-sidebar-dock={sidebarDock}
        data-ownership={tab.ownership}
      >
        <Toolbar label="Browser" chrome={TOOLBAR_CHROME.browser} arrows>
          <div className="browser-pane__nav arden-icon-row">
            <Button
              iconOnly
              size="xs"
              iconTone="faint"
              title="Back"
              onClick={() => void browserBridge().command(tab.tab_ref, "back")}
            >
              <ArrowLeft aria-hidden size={ICON.SM} />
            </Button>
            <Button
              iconOnly
              size="xs"
              iconTone="faint"
              title="Forward"
              onClick={() => void browserBridge().command(tab.tab_ref, "forward")}
            >
              <ArrowRight aria-hidden size={ICON.SM} />
            </Button>
            <Button
              iconOnly
              size="xs"
              iconTone="faint"
              title="Reload"
              onClick={() => void browserBridge().command(tab.tab_ref, "reload")}
            >
              <RefreshCw aria-hidden size={ICON.SM} />
            </Button>
          </div>
          <div className="browser-pane__tab-group">
            <DocumentTabs
              label="Browser tabs"
              tabs={state.tabs.map((item) => ({
                id: item.tab_ref,
                label: item.title || "New tab",
                title: item.title || "New tab",
                lead: (
                  <SiteMark
                    url={item.url}
                    favicon={item.favicon_url}
                    agent={agentUsesTab(item, engaged)}
                  />
                ),
                trail: item.loading ? (
                  <StatusMark kind="dot" tone="accent" live label="Loading" />
                ) : undefined,
                closeLabel: `Close ${item.title || "tab"}`,
                field:
                  item.tab_ref === tab.tab_ref ? (
                    <form onSubmit={navigate}>
                      <input
                        ref={addressRef}
                        aria-label="Browser address"
                        inputMode="url"
                        value={address}
                        onChange={(event) => setAddress(event.target.value)}
                        onFocus={(event) => event.currentTarget.select()}
                        spellCheck={false}
                      />
                    </form>
                  ) : undefined
              }))}
              selectedId={tab.tab_ref}
              onSelect={(target) => void browserBridge().select(target)}
              onClose={(target) => void browserBridge().close(target)}
              onMenu={(target, at) => setTabMenu({ ...at, tabRef: target })}
              after={
                <Button iconOnly size="2xs" iconTone="faint" title="New tab" onClick={newTab}>
                  <Plus aria-hidden size={ICON.XS} />
                </Button>
              }
            />
          </div>
          <div className="browser-pane__actions arden-icon-row">
            <Button
              variant="ghost"
              size="sm"
              textRole="toolbar"
              leadingIcon={<UserAdd01 aria-hidden size={ICON.XS} />}
              active={tab.ownership === BROWSER_TAB_OWNERSHIP.user}
              aria-label={takeoverLabel}
              title={takeoverLabel}
              onClick={toggleOwnership}
            >
              {takeoverLabel}
            </Button>
            <div className="browser-pane__secondary arden-icon-row">
              <Button
                iconOnly
                size="2xs"
                iconTone="faint"
                className="browser-pane__auto-scale"
                title="Fit page to pane"
                aria-pressed={autoScale}
                onClick={fitPage}
              >
                <Monitor aria-hidden size={ICON.XS} />
              </Button>
              <Button
                iconOnly
                size="2xs"
                iconTone="faint"
                tooltipSide="top"
                title="Browser procedures"
                aria-pressed={proceduresOpen}
                onClick={showProcedures}
              >
                <Zap aria-hidden size={ICON.XS} />
              </Button>
              <Button
                iconOnly
                size="2xs"
                iconTone="faint"
                tooltipSide="top"
                title={expanded ? "Restore browser pane" : "Expand browser"}
                onClick={toggleExpanded}
              >
                <IconSwap
                  state={expanded ? "b" : "a"}
                  iconA={<Maximize2 size={ICON.XS} />}
                  iconB={<Minimize2 size={ICON.XS} />}
                />
              </Button>
              <Button
                iconOnly
                size="2xs"
                iconTone="faint"
                title="Hide browser pane"
                onClick={onClose}
              >
                <X aria-hidden size={ICON.XS} />
              </Button>
            </div>
            <Button
              iconOnly
              size="2xs"
              iconTone="faint"
              className="browser-pane__more"
              title="Browser actions"
              aria-expanded={actionsMenu !== null}
              onClick={(event) => setActionsMenu(menuUnder(event, "end"))}
            >
              <MoreHorizontal aria-hidden size={ICON.XS} />
            </Button>
          </div>
        </Toolbar>
        <SitePermissionPrompt tab={tab} anchor={addressRef} hidden={hidden} />

        <ContextMenu
          state={tabMenu}
          onClose={() => setTabMenu(null)}
          ariaLabel="Tab actions"
          entries={tabMenuEntries(state.tabs, tabMenu?.tabRef)}
        />
        <ContextMenu
          state={actionsMenu}
          onClose={() => setActionsMenu(null)}
          ariaLabel="Browser actions"
          entries={actions}
        />

        {proceduresOpen && renderProcedures({ onClose: () => setProceduresOpen(false) })}

        <div className="browser-pane__viewport" aria-hidden>
          <div ref={pageRef} className="browser-pane__page">
            {still !== null && (
              <img className="browser-pane__still" src={still} alt="" draggable={false} />
            )}
          </div>
        </div>
      </aside>
      {!expanded && <RightPanelResizeHandle />}
    </>
  );
}

function tabMenuEntries(tabs: readonly BrowserTab[], tabRef: string | undefined): MenuEntry[] {
  const tab = tabs.find((candidate) => candidate.tab_ref === tabRef);
  if (!tab) return [];
  const browser = browserBridge();
  const address: MenuEntry[] = /^https?:/i.test(tab.url)
    ? [
        {
          id: "open-external",
          label: "Open in default browser",
          run: () => void linksBridge().openExternal(tab.url)
        },
        { id: "copy-url", label: "Copy URL", run: () => void copyText(tab.url) },
        { id: "sep-address", type: "separator" }
      ]
    : [];
  return [
    ...address,
    {
      id: "duplicate",
      label: "Duplicate tab",
      run: () =>
        void browser.open({ url: tab.url, profile_ref: tab.profile_ref, from_tab_ref: tab.tab_ref })
    },
    { id: "reload", label: "Reload", run: () => void browser.command(tab.tab_ref, "reload") },
    { id: "sep", type: "separator" },
    {
      id: "close-others",
      label: "Close other tabs",
      disabled: tabs.length < 2,
      run: () => {
        for (const other of tabs)
          if (other.tab_ref !== tab.tab_ref) void browser.close(other.tab_ref);
      }
    },
    { id: "close", label: "Close tab", run: () => void browser.close(tab.tab_ref) }
  ];
}
