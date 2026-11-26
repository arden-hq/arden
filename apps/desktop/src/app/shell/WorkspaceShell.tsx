import { SkipLink } from "@/components/ui/SkipLink";
import { useRef, type ReactNode } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { AnimatePresence, motion } from "motion/react";
import { openBrowserPage } from "@/actions/browserPane";
import { AppSidebar, AppSidebarCard } from "@/app/AppSidebar";
import type { useNativePreview } from "@/app/shell/useNativePreview";
import type { ShellState } from "@/app/shell/useShellState";
import { SidebarToggle } from "@/components/domain/SidebarToggle";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { PreparedRouteView } from "@/components/workspace/PreparedRouteView";
import { ShellNav } from "@/components/workspace/ShellNav";
import { SidebarResizeHandle } from "@/components/workspace/SidebarResizeHandle";
import { WorkspaceRouteHost } from "@/components/workspace/WorkspaceRouteHost";
import { WorkspaceStage } from "@/components/workspace/WorkspaceStage";
import { LiveUpdatesStatus } from "@/features/automations";
import { BrowserBackgroundPreview, BrowserPane, BrowserViewPlacer } from "@/features/browser";
import { Chat } from "@/features/chat";
import { MainLanding, SpaceRoom } from "@/features/spaces";
import { ServiceBanner, ServiceUpdating } from "@/features/service-status";
import { BrowserProcedures } from "@/features/browser-procedures";
import { SessionSyncMirror } from "@/hooks/useEvents";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { SIDEBAR_TRANSITION } from "@/lib/motion/tokens";
import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import type { Route } from "@/lib/shell/route";
import type { ServiceScreen } from "@/lib/desktop/serviceScreen";
import { useStore } from "@/stores";
import { SHELL_WORKSPACE } from "@/lib/shell/shellOwnership";
import { AUTOMATION_STREAM_PHASE } from "@/stores/automation-domain";
import { SERVICE_SCREEN_KIND } from "@/lib/desktop/serviceScreen";

function workspacePage(route: Route): ReactNode {
  if (route.panel) return <PreparedRouteView route={WORKSPACE_ROUTES[route.panel].route} />;
  if (route.workspace === SHELL_WORKSPACE.space && route.spaceKey) {
    return <SpaceRoom spaceKey={route.spaceKey} renderChat={(props) => <Chat {...props} />} />;
  }
  return route.workspace === SHELL_WORKSPACE.home ? <MainLanding /> : <Chat />;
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
  const running = useStore((s) => s.running);
  const connected = useStore((s) => s.connected);
  const liveUpdatesFailed = useStore(
    (s) => s.automationStream.phase === AUTOMATION_STREAM_PHASE.failed
  );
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
  const drawerTransition = SIDEBAR_TRANSITION;

  return (
    <>
      <SkipLink href="#board-shell-content" className="skip-to-content">
        Skip to content
      </SkipLink>
      <SessionSyncMirror sessionId={syncSessionId} />
      <div className="window-drag-region" aria-hidden />
      <motion.div
        ref={sidebarPeekRef}
        className={
          browser.active && shell.browserFullBleed
            ? "surface-panel surface-sidebar surface-radius-lg absolute top-2 left-2 bottom-2 z-[var(--z-panel-overlay)] w-[var(--sidebar-width,288px)] max-w-[calc(100vw-1rem)] overflow-hidden"
            : "workspace-rail-dock absolute top-0 left-0 bottom-0 z-[var(--z-shell)] w-[var(--sidebar-width,288px)] max-w-[100vw] overflow-hidden"
        }
        data-collapsed={sidebar.collapsed ? "true" : "false"}
        initial={false}
        animate={{ x: sidebar.collapsed ? "-100%" : 0 }}
        transition={drawerTransition}
        onAnimationStart={() => sidebar.setDrawerSettled(false)}
        onAnimationComplete={() => sidebar.setDrawerSettled(sidebar.collapsed)}
        style={{ pointerEvents: sidebar.collapsed ? "none" : "auto" }}
        aria-hidden={sidebar.collapsed}
        inert={sidebar.collapsed}
      >
        <AppSidebar collapsed={sidebar.collapsed} settled={sidebar.drawerSettled} />
        <SidebarResizeHandle />
      </motion.div>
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
          className="board-shell-content absolute top-0 bottom-0 overflow-hidden bg-bg"
        >
          <WorkspaceStage
            geometryKey={`${sidebar.collapsed}:${sidebarDockSide}:${route.workspace}:${browser.active && !browser.expanded}:${browser.expanded}`}
            routeKey={route.key}
            drawerKey={`${sidebar.collapsed}:${sidebarDockSide}`}
            drawerTransition={drawerTransition}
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
