import { SkipLink } from "@/components/ui/SkipLink";
import { useRef, type ReactNode } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { AnimatePresence } from "motion/react";
import { openBrowserPage } from "@/actions/browserPane";
import { AppSidebar, AppSidebarCard } from "@/app/AppSidebar";
import { RailDock } from "@/components/layout/RailDock";
import { SIDEBAR_TRANSITION } from "@/lib/motion/tokens";
import type { useNativePreview } from "@/app/shell/useNativePreview";
import type { ShellState } from "@/app/shell/useShellState";
import { SidebarToggle } from "@/components/domain/SidebarToggle";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { PreparedRouteView } from "@/components/workspace/PreparedRouteView";
import { ShellNav } from "@/components/workspace/ShellNav";
import { SidebarResizeHandle } from "@/components/workspace/SidebarResizeHandle";
import { StageGrain } from "@/components/workspace/StageGrain";
import { WorkspaceRouteHost } from "@/components/workspace/WorkspaceRouteHost";
import { WorkspaceStage } from "@/components/workspace/WorkspaceStage";
import { LiveUpdatesStatus } from "@/features/automations";
import { BrowserBackgroundPreview, BrowserPane, BrowserViewPlacer } from "@/features/browser";
import { Chat, selectChatStageCentered } from "@/features/chat";
import { MainLanding, SpaceRoom } from "@/features/spaces";
import { ServiceBanner, ServiceUpdating } from "@/features/service-status";
import { BrowserProcedures } from "@/features/browser-procedures";
import { SessionSyncMirror } from "@/hooks/useEvents";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import type { Route } from "@/lib/shell/route";
import type { ServiceScreen } from "@/lib/desktop/serviceScreen";
import { useStore } from "@/stores";
import { SERVICE_SCREEN_KIND } from "@/lib/desktop/serviceScreen";

function workspacePage(route: Route): ReactNode {
  if (route.panel) return <PreparedRouteView route={WORKSPACE_ROUTES[route.panel].route} />;
  if (route.workspace === "space" && route.spaceKey) {
    return <SpaceRoom spaceKey={route.spaceKey} renderChat={(props) => <Chat {...props} />} />;
  }
  return route.workspace === "home" ? <MainLanding /> : <Chat />;
}

export function WorkspaceShell({
  shell,
  native,
  serviceScreen,
  retryLiveUpdates,
  syncSessionId
}: {
  readonly shell: ShellState;
  readonly native: ReturnType<typeof useNativePreview>;
  readonly serviceScreen: ServiceScreen;
  readonly retryLiveUpdates: () => void;
  readonly syncSessionId: string | null;
}): React.JSX.Element {
  const { route, sidebar, browser } = shell;
  const chatCentered = useStore(selectChatStageCentered);
  const isChatWorkspace = route.workspace === "chat" || route.workspace === "space";
  const running = useStore((s) => s.running);
  const connected = useStore((s) => s.connected);
  const liveUpdatesFailed = useStore((s) => s.automationStream.phase === "failed");
  const sidebarDockSide = useStore((s) => s.prefs.sidebarDock.side);
  const browserAutoScale = useStore((s) => s.prefs.browserAutoScale);
  const browserPreviewPosition = useStore((s) => s.prefs.browserPreviewPosition);
  const setPref = useStore((s) => s.setPref);
  const hideBrowserPane = useStore((s) => s.hideBrowserPane);
  const sidebarPeekRef = useRef<HTMLDivElement>(null);
  useOverlayFootprint(sidebarPeekRef, browser.active && shell.browserFullBleed);
  useAfterLayout(() => {
    document.documentElement.toggleAttribute("data-sidebar-hidden", sidebar.collapsed);
    return () => document.documentElement.removeAttribute("data-sidebar-hidden");
  }, [sidebar.collapsed]);

  return (
    <>
      <SkipLink href="#board-shell-content" className="skip-to-content">
        Skip to content
      </SkipLink>
      <SessionSyncMirror sessionId={syncSessionId} />
      <div className="window-drag-region" aria-hidden />
      <RailDock
        ref={sidebarPeekRef}
        place={browser.active && shell.browserFullBleed ? "overlay" : "dock"}
        collapsed={sidebar.collapsed}
        onMoveStart={() => sidebar.setDrawerSettled(false)}
        onMoveEnd={() => sidebar.setDrawerSettled(sidebar.collapsed)}
      >
        <AppSidebar collapsed={sidebar.collapsed} settled={sidebar.drawerSettled} />
        <SidebarResizeHandle />
      </RailDock>
      <AppSidebarCard collapsed={sidebar.collapsed} />
      <SidebarToggle
        visible={!shell.ownsRail}
        hidden={sidebar.collapsed}
        onToggle={sidebar.toggle}
      />
      <ShellNav />
      <AnimatePresence initial={false}>
        {connected && liveUpdatesFailed && serviceScreen.kind === SERVICE_SCREEN_KIND.none && (
          <LiveUpdatesStatus key="live-updates-status" retry={retryLiveUpdates} />
        )}
      </AnimatePresence>
      <ServiceBanner sidebarHidden={sidebar.collapsed} />
      <ServiceUpdating screen={serviceScreen} />
      <ErrorBoundary label="page" resetKey={route.key}>
        <main
          id="board-shell-content"
          tabIndex={-1}
          data-workspace={route.workspace}
          data-sidebar-hidden={sidebar.collapsed ? "true" : "false"}
          data-sidebar-dock={sidebarDockSide}
          data-browser-open={browser.active && !browser.expanded ? "true" : "false"}
          data-service-banner={
            serviceScreen.kind === SERVICE_SCREEN_KIND.outage ||
            serviceScreen.kind === SERVICE_SCREEN_KIND.back
              ? "true"
              : undefined
          }
          className="board-shell-content"
        >
          <StageGrain centered={isChatWorkspace ? chatCentered : false} dimmed={!isChatWorkspace} />
          <WorkspaceStage
            geometryKey={`${sidebar.collapsed}:${sidebarDockSide}:${route.workspace}:${browser.active && !browser.expanded}:${browser.expanded}`}
            routeKey={route.key}
            drawerKey={`${sidebar.collapsed}:${sidebarDockSide}`}
            drawerTransition={SIDEBAR_TRANSITION}
          >
            <WorkspaceRouteHost routeKey={route.key}>{workspacePage(route)}</WorkspaceRouteHost>
          </WorkspaceStage>
        </main>
      </ErrorBoundary>
      {browser.available && (
        <BrowserPane
          renderProcedures={({ onClose }) => <BrowserProcedures onClose={onClose} />}
          state={browser.state}
          expanded={browser.expanded}
          hidden={browser.hidden}
          sidebarHidden={sidebar.collapsed}
          sidebarDock={sidebarDockSide}
          autoScale={browserAutoScale}
          onAutoScaleChange={(enabled) => setPref("browserAutoScale", enabled)}
          onExpandedChange={browser.setExpanded}
          onClose={hideBrowserPane}
        />
      )}
      <BrowserViewPlacer autoScale={browserAutoScale} />
      {browser.available && browser.hidden && !native.active && (
        <BrowserBackgroundPreview
          tabs={browser.state.tabs}
          turnActive={running}
          turnBrowserEngaged={browser.turnEngaged}
          position={browserPreviewPosition}
          onPositionChange={(position) => setPref("browserPreviewPosition", position)}
          onOpen={openBrowserPage}
        />
      )}
    </>
  );
}
