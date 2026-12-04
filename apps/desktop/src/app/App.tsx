import "@/app/workspaceRoutes";
import "@/app/markdownFences";
import "@/app/toastOpener";
import "@/app/serverEffects";
import { QueryClientProvider } from "@tanstack/react-query";
import { ShellOverlays } from "@/app/overlays";
import { NativePreview } from "@/app/shell/NativePreview";
import { AppMenus, isTraceDemoHash, useAppServices, useHash } from "@/app/shell/useAppServices";
import { BrowserScopeSync } from "@/app/shell/useBrowserShell";
import { useNativePreview } from "@/app/shell/useNativePreview";
import { useShellState } from "@/app/shell/useShellState";
import { useWindowChrome } from "@/app/shell/useWindowChrome";
import { SpaceStatesProvider } from "@/app/SpaceStatesProvider";
import { WorkspaceShell } from "@/app/shell/WorkspaceShell";
import { MotionPolicy } from "@/components/MotionPolicy";
import { ModalScrim } from "@/components/ui/ModalScrim";
import { Toaster } from "@/components/ui/Toaster";
import { FirstRun, useOnboardingKickoff } from "@/features/onboarding";
import { ProblemReport } from "@/features/feedback";
import { ServiceCantStart, ServiceUpdating } from "@/features/service-status";
import { queryClient } from "@/lib/data/queryClient";
import { useServiceScreen, SERVICE_SCREEN_KIND } from "@/lib/desktop/serviceScreen";
import { markBoot } from "@/lib/desktop/bootMarks";
import { useStore } from "@/stores";
import { useOnMount } from "@/lib/react/useOnMount";
import { ONBOARDING_STEP } from "@/stores/pref-types";

export function App(): React.JSX.Element {
  useOnMount(() => markBoot("app_mounted"));
  return (
    <QueryClientProvider client={queryClient}>
      <MotionPolicy>
        <AppMenus />
        <BrowserScopeSync />
        <AppScreens />
      </MotionPolicy>
    </QueryClientProvider>
  );
}

function AppScreens() {
  const hash = useHash();
  const { retryLiveUpdates } = useAppServices(hash);
  useWindowChrome();
  const onboarding = useStore((s) => s.prefs.onboarding);
  const serviceScreen = useServiceScreen();
  const shell = useShellState();
  const native = useNativePreview();
  useOnboardingKickoff();

  if (serviceScreen.kind === SERVICE_SCREEN_KIND.cantStart) {
    return (
      <>
        <div className="window-drag-region" aria-hidden />
        <ServiceCantStart screen={serviceScreen} />
        <ModalScrim />
        <ProblemReport />
        <Toaster />
        <NativePreview native={native} />
      </>
    );
  }

  if (onboarding !== ONBOARDING_STEP.done && onboarding !== ONBOARDING_STEP.kickoff) {
    return (
      <>
        <FirstRun step={onboarding} />
        <ServiceUpdating screen={serviceScreen} />
        <Toaster />
        <NativePreview native={native} />
      </>
    );
  }

  return (
    <SpaceStatesProvider>
      <WorkspaceShell
        shell={shell}
        native={native}
        serviceScreen={serviceScreen}
        retryLiveUpdates={retryLiveUpdates}
        syncSessionId={isTraceDemoHash(hash) ? null : shell.route.sessionId}
      />
      <ShellOverlays ownsRail={shell.ownsRail} native={native} />
    </SpaceStatesProvider>
  );
}
