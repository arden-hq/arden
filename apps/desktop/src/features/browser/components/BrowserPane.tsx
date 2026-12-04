import { useOncePerFrame } from "@/lib/react/useFrames";
import type { MenuEntry } from "@/lib/menu/model";
import { Toolbar } from "@/components/ui/Toolbar";
import { browserBridge, linksBridge } from "@/lib/desktop/bridge";
import { useRef, useState, type ReactNode, type FormEvent } from "react";
import clsx from "clsx";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  X
} from "@/components/icons";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { copyText } from "@/lib/desktop/clipboard";
import { Button } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { IconSwap } from "@/components/ui/IconSwap";
import { MotionMark } from "@/components/ui/MotionMark";
import { SiteMark, SiteMarkStack } from "@/components/ui/SiteMark";
import { RightPanelResizeHandle } from "@/components/workspace/RightPanelResizeHandle";
import {
  addressTarget,
  publishViewportRect,
  usePaneStill,
  warmPaneStill
} from "../lib/browserSurface";
import {
  clearAddressFocus,
  openTabForTyping,
  usePendingAddressFocus
} from "@/lib/browser/addressFocus";
import { shownAddress, siteHost } from "@/lib/browser/siteHost";
import { ICON } from "@/lib/theme/icons";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { useStore } from "@/stores";
import { SitePermissionPrompt } from "./SitePermissionPrompt";
import { BrowserTabMark, BrowserTabMenu, HostLabel } from "@/components/domain/BrowserTabMenu";
import { type BrowserTabStatus, tabStatus } from "@/domain/browser/openPages";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useMutationObserver, useResizeObserver } from "@/lib/react/observeLayout";
import { useOnMount } from "@/lib/react/useOnMount";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

const STACKED_MARKS = 3;

function selectedTab(state: BrowserState): BrowserTab | null {
  return state.tabs.find((tab) => tab.selected) ?? state.tabs[0] ?? null;
}

function ownershipLabel(tab: BrowserTab): string {
  if (tab.ownership === "agent") return "Take control";
  if (tab.agent_activity_sequence > 0) return "Resume agent";
  return "Give to Arden";
}

function isBlankUrl(url: string): boolean {
  return !url || url === "about:blank";
}

export function BrowserPane({
  renderProcedures,
  state,
  expanded,
  hidden,
  sidebarHidden,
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
  autoScale: boolean;
  onAutoScaleChange: (enabled: boolean) => void;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
}): React.JSX.Element | null {
  const tab = selectedTab(state);
  const paneRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const locationRef = useRef<HTMLDivElement>(null);
  const tabsButtonRef = useRef<HTMLButtonElement>(null);
  const [proceduresOpen, setProceduresOpen] = useState(false);
  const [tabsOpen, setTabsOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<(ContextMenuPosition & { tabRef: string }) | null>(null);
  const [actionsMenu, setActionsMenu] = useState<MenuAt | null>(null);

  const engagedTabs = useRunEngaged("browser");
  const running = useStore((s) => s.running);
  const tabRef = tab?.tab_ref ?? null;
  const engaged = running && tabRef !== null && engagedTabs.has(tabRef);
  const status = tab ? tabStatus(tab, engaged) : undefined;
  const agentWorking = status?.kind === "working";
  const showingFallback = status?.kind === "sleeping" || status?.kind === "error";
  const still = usePaneStill({
    box: paneRef,
    tabRef,
    hidden: hidden || showingFallback,
    loading: tab?.loading ?? false,
    url: tab?.url ?? ""
  });

  const syncSurface = () => {
    const node = pageRef.current;
    const rect = node?.getBoundingClientRect();
    if (!node || !rect || rect.width < 1 || rect.height < 1) return;
    if (tabRef) {
      const radius = Number.parseFloat(getComputedStyle(node).borderBottomLeftRadius);
      publishViewportRect("pane", {
        tabRef,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        radius: Number.isFinite(radius) ? radius : 0,
        agentWorking
      });
    }
  };

  const surfaceFrame = useOncePerFrame(syncSurface);
  const scheduleSurface = surfaceFrame.request;
  const placing = !hidden && !showingFallback && tabRef !== null;
  const surfaceDeps = [expanded, hidden, showingFallback, tabRef, agentWorking];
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

  if (!tab || !status) return null;

  const hostLabel = siteHost(tab.url) || tab.title || "Search or enter URL";
  const showResume = tab.ownership === "user" && tab.agent_activity_sequence > 0;
  const otherWorking = state.tabs.some(
    (item) =>
      item.tab_ref !== tab.tab_ref &&
      tabStatus(item, running && engagedTabs.has(item.tab_ref)).kind === "working"
  );
  const fitPage = () => onAutoScaleChange(!autoScale);
  const showProcedures = () => setProceduresOpen(true);
  const newTab = () => void openTabForTyping({ profile_ref: tab.profile_ref });
  const toggleExpanded = () => onExpandedChange(!expanded);
  const resumeAgent = () => void browserBridge().setOwnership(tab.tab_ref, "agent");
  const toggleOwnership = () =>
    void browserBridge().setOwnership(tab.tab_ref, tab.ownership === "agent" ? "user" : "agent");
  const ownershipActionLabel = ownershipLabel(tab);
  const reloadOrStop = () =>
    void browserBridge().command(tab.tab_ref, tab.loading ? "stop" : "reload");

  const webAddress = /^https?:/i.test(tab.url);
  const actions: MenuEntry[] = [
    { id: "ownership", label: ownershipActionLabel, run: toggleOwnership },
    { id: "fit", label: "Fit page to pane", checked: autoScale, run: fitPage },
    { id: "procedures", label: "Browser procedures", run: showProcedures },
    ...(webAddress
      ? [
          { id: "sep-web", type: "separator" as const },
          {
            id: "open-external",
            label: "Open in default browser",
            run: () => void linksBridge().openExternal(tab.url)
          },
          { id: "copy-url", label: "Copy URL", run: () => void copyText(tab.url) }
        ]
      : []),
    { id: "sep-tabs", type: "separator" },
    {
      id: "duplicate",
      label: "Duplicate tab",
      run: () =>
        void browserBridge().open({
          url: tab.url,
          profile_ref: tab.profile_ref,
          from_tab_ref: tab.tab_ref
        })
    },
    { id: "new-tab", label: "New tab", run: newTab },
    {
      id: "expand",
      label: expanded ? "Restore browser pane" : "Expand browser",
      run: toggleExpanded
    },
    { id: "hide", label: "Hide browser pane", run: onClose },
    { id: "sep-close", type: "separator" },
    { id: "close-tab", label: "Close tab", run: () => void browserBridge().close(tab.tab_ref) }
  ];

  return (
    <>
      <aside
        ref={paneRef}
        className={clsx(
          "browser-pane",
          expanded && "browser-pane--expanded",
          hidden && "browser-pane--hidden",
          sidebarHidden && "browser-pane--sidebar-hidden"
        )}
        aria-label="Browser"
        data-ownership={tab.ownership}
        data-agent-working={agentWorking ? "true" : undefined}
      >
        <Toolbar label="Browser" chrome="browser" arrows>
          <div className="browser-pane__side-left arden-icon-row">
            <Button
              iconOnly
              size="sm"
              iconTone="faint"
              title="Back"
              tooltipDisabled
              disabled={tab.can_go_back === false}
              onClick={() => void browserBridge().command(tab.tab_ref, "back")}
            >
              <ChevronLeft aria-hidden size={ICON.SM} />
            </Button>
            <Button
              iconOnly
              size="sm"
              iconTone="faint"
              title="Forward"
              tooltipDisabled
              disabled={tab.can_go_forward === false}
              onClick={() => void browserBridge().command(tab.tab_ref, "forward")}
            >
              <ChevronRight aria-hidden size={ICON.SM} />
            </Button>
          </div>

          <div ref={locationRef} className="browser-pane__location" data-reveal-scope="">
            <BrowserAddress
              key={tab.tab_ref}
              tab={tab}
              status={status}
              engaged={engaged}
              hidden={hidden}
              hostLabel={hostLabel}
              onReloadOrStop={reloadOrStop}
            />
            <SitePermissionPrompt tab={tab} anchor={locationRef} hidden={hidden} />
          </div>

          <div className="browser-pane__side-right arden-icon-row">
            {showResume && (
              <Button variant="outline" size="xs" onClick={resumeAgent}>
                Resume
              </Button>
            )}
            {state.tabs.length > 1 && (
              <Button
                ref={tabsButtonRef}
                variant="bare"
                className="browser-pane__tabs-trigger"
                aria-label={`${state.tabs.length} open pages`}
                aria-haspopup="menu"
                aria-expanded={tabsOpen}
                data-active={tabsOpen || otherWorking || undefined}
                onPointerEnter={() => warmPaneStill(tab.tab_ref, tab.url)}
                onPointerDown={() => warmPaneStill(tab.tab_ref, tab.url)}
                onClick={() => setTabsOpen((was) => !was)}
              >
                <span className="browser-pane__tabs-stack">
                  {otherWorking ? (
                    <MotionMark motion="relay" size={ICON.XS} />
                  ) : (
                    <SiteMarkStack>
                      {state.tabs.slice(0, STACKED_MARKS).map((item) => (
                        <SiteMark key={item.tab_ref} url={item.url} favicon={item.favicon_url} />
                      ))}
                    </SiteMarkStack>
                  )}
                </span>
                <span className="tabular-nums">{state.tabs.length}</span>
              </Button>
            )}
            <div className="browser-pane__secondary arden-icon-row">
              {!expanded && (
                <Button
                  iconOnly
                  size="sm"
                  iconTone="faint"
                  title="New tab"
                  tooltipDisabled
                  onClick={newTab}
                >
                  <Plus aria-hidden size={ICON.SM} />
                </Button>
              )}
              <Button
                iconOnly
                size="sm"
                iconTone="faint"
                active={expanded}
                title={expanded ? "Restore browser pane" : "Expand browser"}
                tooltipDisabled
                onPointerEnter={() => warmPaneStill(tab.tab_ref, tab.url)}
                onClick={toggleExpanded}
              >
                <IconSwap
                  state={expanded ? "b" : "a"}
                  iconA={<Maximize2 size={ICON.XS} />}
                  iconB={<Minimize2 size={ICON.XS} />}
                />
              </Button>
            </div>
            <Button
              iconOnly
              size="sm"
              iconTone="faint"
              title="Browser actions"
              tooltipDisabled
              aria-expanded={actionsMenu !== null}
              onPointerEnter={() => warmPaneStill(tab.tab_ref, tab.url)}
              onClick={(event) => setActionsMenu(menuUnder(event, "end"))}
            >
              <MoreHorizontal aria-hidden size={ICON.SM} />
            </Button>
            <CloseButton
              iconOnly
              size="sm"
              iconTone="faint"
              title="Hide browser pane"
              tooltipDisabled
              onClick={onClose}
            />
          </div>
        </Toolbar>

        <BrowserTabMenu
          open={tabsOpen && !hidden && state.tabs.length > 1}
          onClose={() => setTabsOpen(false)}
          anchor={tabsButtonRef}
          tabs={state.tabs}
          selectedTabRef={tab.tab_ref}
          engagedTabRefs={running ? engagedTabs : undefined}
          onSelect={(target) => void browserBridge().select(target)}
          onCloseTabs={(refs) => {
            for (const ref of refs) void browserBridge().close(ref);
          }}
          onNewTab={newTab}
          onTabContextMenu={(target, at) => {
            setTabsOpen(false);
            setTabMenu({ ...at, tabRef: target });
          }}
        />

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

        <div className="browser-pane__viewport" aria-hidden={!showingFallback}>
          <div ref={pageRef} className="browser-pane__page">
            {still !== null && !showingFallback && (
              <img
                className="browser-pane__still"
                src={still}
                alt=""
                decoding="async"
                draggable={false}
              />
            )}
            {status.kind === "sleeping" && (
              <div className="browser-pane__status">
                <MotionMark motion="relay" size={ICON.LG} />
                <span className="text-muted text-label">Restoring…</span>
              </div>
            )}
            {status.kind === "error" && (
              <div className="browser-pane__status">
                <span className="text-ink text-body">Couldn’t load page</span>
                <Button
                  variant="outline"
                  size="sm"
                  leadingIcon={RefreshCw}
                  onClick={() => void browserBridge().command(tab.tab_ref, "reload")}
                >
                  Reload
                </Button>
              </div>
            )}
          </div>
        </div>
      </aside>
      {!expanded && <RightPanelResizeHandle />}
    </>
  );
}

type AddressDraft = { kind: "idle"; url: string; text: string } | { kind: "editing"; text: string };

function draftText(draft: AddressDraft, url: string): string {
  if (draft.kind === "editing" || draft.url === url) return draft.text;
  return shownAddress(url);
}

function BrowserAddress({
  tab,
  status,
  engaged,
  hidden,
  hostLabel,
  onReloadOrStop
}: {
  tab: BrowserTab;
  status: BrowserTabStatus;
  engaged: boolean;
  hidden: boolean;
  hostLabel: string;
  onReloadOrStop: () => void;
}): React.JSX.Element {
  const addressRef = useRef<HTMLInputElement>(null);
  const { url } = tab;
  const [draft, setDraft] = useState<AddressDraft>(() => ({
    kind: "idle",
    url,
    text: shownAddress(url)
  }));
  const pendingFocus = usePendingAddressFocus();
  const wantsAddressFocus = !hidden && pendingFocus !== undefined && pendingFocus === tab.tab_ref;
  const editing = draft.kind === "editing" || wantsAddressFocus;
  const address = draftText(draft, url);
  const blank = isBlankUrl(url);

  const stopEditing = () =>
    setDraft((previous) =>
      previous.kind === "idle" ? previous : { kind: "idle", url, text: previous.text }
    );

  useFocusWhen(
    !hidden && editing,
    () => {
      const input = addressRef.current;
      if (!input) return;
      if (wantsAddressFocus) {
        clearAddressFocus();
        setDraft((previous) =>
          previous.kind === "editing"
            ? previous
            : { kind: "editing", text: draftText(previous, url) }
        );
      }
      input.focus();
      input.select();
    },
    { restartOn: [editing, pendingFocus] }
  );

  useEventListener(
    addressRef,
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setDraft({ kind: "idle", url, text: shownAddress(url) });
    },
    { enabled: !hidden && (editing || blank) }
  );

  const navigate = (event: FormEvent) => {
    event.preventDefault();
    const target = addressTarget(address);
    stopEditing();
    if (target === undefined) return;
    void browserBridge().navigate(tab.tab_ref, target);
  };

  if (editing || blank) {
    return (
      <form className="browser-pane__address" onSubmit={navigate}>
        <input
          ref={addressRef}
          aria-label="Browser address"
          inputMode="url"
          placeholder="Search or enter URL"
          value={address}
          onChange={(event) => {
            const text = event.target.value;
            setDraft((previous) =>
              previous.kind === "editing" ? { kind: "editing", text } : { kind: "idle", url, text }
            );
          }}
          onBlur={stopEditing}
          spellCheck={false}
        />
      </form>
    );
  }

  return (
    <div className="browser-pane__host-row" data-loading={tab.loading ? "true" : undefined}>
      <Button
        variant="bare"
        className="browser-pane__host"
        aria-label={tab.title || hostLabel}
        onClick={() => setDraft({ kind: "editing", text: shownAddress(url) })}
      >
        <BrowserTabMark tab={tab} engaged={engaged} />
        <HostLabel
          host={hostLabel}
          muted={status.kind === "sleeping"}
          working={status.kind === "working"}
        />
      </Button>
      <Button
        iconOnly
        size="2xs"
        iconTone="faint"
        data-reveal={tab.loading ? undefined : true}
        title={tab.loading ? "Stop" : "Reload"}
        tooltipDisabled
        onClick={onReloadOrStop}
      >
        {tab.loading ? <X aria-hidden size={ICON.XS} /> : <RefreshCw aria-hidden size={ICON.XS} />}
      </Button>
    </div>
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
