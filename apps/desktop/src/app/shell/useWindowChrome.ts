import { linksBridge, optionalWindowBridge, windowBridge } from "@/lib/desktop/bridge";
import { installNativeContextMenu } from "@/lib/menu/nativeContextMenu";
import { APP_CONTEXT_MENU } from "@/app/contextMenuItems";
import { useStore } from "@/stores";
import { ONBOARDING_STEP } from "@/stores/pref-types";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import { useReduceMotionPref } from "@/hooks/useReduceMotion";
import { useReadingTextSizeEffect } from "@/hooks/useReadingTextSizeEffect";
import { useReadingWidthEffect } from "@/hooks/useReadingWidthEffect";
import { useEventListener } from "@/lib/react/useEventListener";
import { useSubscription } from "@/lib/react/useSubscription";
import { useOnMount } from "@/lib/react/useOnMount";
import { useMirror } from "@/lib/react/useMirror";

function useNativeContextMenu(): void {
  useOnMount(() => installNativeContextMenu(APP_CONTEXT_MENU));
}

function syncWindowZoom(): void {
  void windowBridge()
    .syncZoom()
    .then((zoom) => {
      document.documentElement.style.setProperty("--window-zoom", String(zoom));
    });
}

function useFullscreenClass(): void {
  useSubscription(() => {
    const root = document.documentElement;
    const setFullscreen = (isFullScreen: boolean) => {
      root.dataset.fullscreen = isFullScreen ? "true" : "false";
    };
    void windowBridge().isFullScreen().then(setFullscreen);
    const unsubscribe = windowBridge().onFullScreenChange(setFullscreen);
    syncWindowZoom();
    return () => {
      root.style.removeProperty("--window-zoom");
      unsubscribe?.();
      delete root.dataset.fullscreen;
    };
  }, []);
  useEventListener(window, "resize", syncWindowZoom);
}

function useDockWidthVars(): void {
  const sidebarWidth = useStore((s) => s.prefs.sidebarWidth);
  const browserPaneWidth = useStore((s) => s.prefs.browserPaneWidth);
  useMirror(sidebarWidth, (width) =>
    document.documentElement.style.setProperty("--sidebar-width", `${width}px`)
  );
  useMirror(browserPaneWidth, (width) =>
    document.documentElement.style.setProperty("--browser-pane-width", `${width}px`)
  );
}

export function useWindowChrome(): void {
  const linkOpenBehavior = useStore((s) => s.prefs.linkOpenBehavior);
  const onboarding = useStore((s) => s.prefs.onboarding);
  const inOnboarding =
    onboarding !== ONBOARDING_STEP.done && onboarding !== ONBOARDING_STEP.kickoff;
  useMirror(linkOpenBehavior, (behavior) => void linksBridge().setOpenBehavior(behavior));
  useMirror(inOnboarding, (active) => {
    void optionalWindowBridge()
      ?.setOnboardingMode(active)
      .then(() => syncWindowZoom());
  });
  useDockWidthVars();
  useThemeEffect();
  useCornerProfileEffect();
  useReadingWidthEffect();
  useReadingTextSizeEffect();
  useReduceMotionPref();
  useFullscreenClass();
  useNativeContextMenu();
}
