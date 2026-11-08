import { useEffect } from "react";
import { linksBridge, windowBridge } from "@/lib/desktop/bridge";
import { IS_DESKTOP_MAC } from "@/lib/dom/platform";
import { installNativeContextMenu } from "@/lib/menu/nativeContextMenu";
import { APP_CONTEXT_MENU } from "@/app/contextMenuItems";
import { useStore } from "@/stores";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import { useReduceMotionPref } from "@/hooks/useReduceMotion";
import { useReadingTextSizeEffect } from "@/hooks/useReadingTextSizeEffect";
import { useReadingWidthEffect } from "@/hooks/useReadingWidthEffect";

function useNativeContextMenu(): void {
  useEffect(() => installNativeContextMenu(APP_CONTEXT_MENU), []);
}

function useFullscreenClass(): void {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.desktop = IS_DESKTOP_MAC ? "true" : "false";
    const setFullscreen = (isFullScreen: boolean) => {
      root.dataset.fullscreen = isFullScreen ? "true" : "false";
    };
    void windowBridge().isFullScreen().then(setFullscreen);
    const unsubscribe = windowBridge().onFullScreenChange(setFullscreen);
    // Page zoom persists per origin and changes under Cmd+= / Cmd+-; each
    // change resizes the CSS viewport. The native buttons follow, and the
    // chrome learns the factor so it can reserve their unscaled width.
    const syncZoom = () =>
      void windowBridge()
        .syncZoom()
        .then((zoom) => {
          root.style.setProperty("--window-zoom", String(zoom));
        });
    syncZoom();
    window.addEventListener("resize", syncZoom);
    return () => {
      window.removeEventListener("resize", syncZoom);
      root.style.removeProperty("--window-zoom");
      unsubscribe?.();
      delete root.dataset.fullscreen;
      delete root.dataset.desktop;
    };
  }, []);
}

function useDockWidthVars(): void {
  const sidebarWidth = useStore((s) => s.prefs.sidebarWidth);
  const browserPaneWidth = useStore((s) => s.prefs.browserPaneWidth);
  useEffect(() => {
    document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  }, [sidebarWidth]);
  useEffect(() => {
    document.documentElement.style.setProperty("--browser-pane-width", `${browserPaneWidth}px`);
  }, [browserPaneWidth]);
}

export function useWindowChrome(): void {
  const linkOpenBehavior = useStore((s) => s.prefs.linkOpenBehavior);
  useEffect(() => {
    void linksBridge().setOpenBehavior(linkOpenBehavior);
  }, [linkOpenBehavior]);
  useDockWidthVars();
  useThemeEffect();
  useCornerProfileEffect();
  useReadingWidthEffect();
  useReadingTextSizeEffect();
  useReduceMotionPref();
  useFullscreenClass();
  useNativeContextMenu();
}
