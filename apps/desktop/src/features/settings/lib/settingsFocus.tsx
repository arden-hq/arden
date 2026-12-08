import "@/features/settings/settings-focus.css";
import { useMemo, type ReactNode } from "react";
import { after, afterFrames, type Cancel } from "@/lib/dom/schedule";
import type { AppSettingsTargetId } from "@/lib/navigation/appDestination";
import { useSubscription } from "@/lib/react/useSubscription";
import type { SettingsTabId } from "@/stores/pref-types";
import { SettingsFocusContext, type SettingsFocus } from "./settingsFocusContext";
import { fallbackAnchorForTarget } from "./settingsTarget";

const FOCUS_OBSERVE_TIMEOUT_MS = 5_000;
const FALLBACK_SETTLE_MS = 450;
const FOCUS_WASH_MS = 1_800;

function findVisibleAnchor(
  container: HTMLElement,
  target: AppSettingsTargetId
): HTMLElement | null {
  const candidates = container.querySelectorAll<HTMLElement>(
    `[data-setting-anchor="${CSS.escape(target)}"]`
  );
  for (const el of candidates) {
    if (el.closest("[inert]") === null && el.closest('[aria-hidden="true"]') === null) {
      return el;
    }
  }
  return null;
}

function clearFocused(container: HTMLElement): void {
  for (const el of container.querySelectorAll<HTMLElement>('[data-setting-focused="true"]')) {
    el.removeAttribute("data-setting-focused");
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function SettingsFocusProvider({
  container,
  open,
  tab,
  target,
  arrival,
  children
}: {
  readonly container: HTMLElement | null;
  readonly open: boolean;
  readonly tab: SettingsTabId;
  readonly target: AppSettingsTargetId | null;
  readonly arrival: number;
  readonly children: ReactNode;
}): React.JSX.Element {
  const value = useMemo<SettingsFocus>(() => ({ target, arrival }), [target, arrival]);

  useSubscription(() => {
    if (!open || target === null || arrival <= 0 || container === null) return;

    const fallbackTarget = fallbackAnchorForTarget(target);
    let observer: MutationObserver | undefined;
    let cancelTimeout: Cancel | undefined;
    let cancelFallbackTimer: Cancel | undefined;
    let cancelFrame: Cancel | undefined;
    let cancelWash: Cancel | undefined;
    let focusedElement: HTMLElement | undefined;
    let primarySettled = false;
    let fallbackShown = false;

    const cleanup = () => {
      observer?.disconnect();
      observer = undefined;
      cancelTimeout?.();
      cancelTimeout = undefined;
      cancelFallbackTimer?.();
      cancelFallbackTimer = undefined;
      cancelFrame?.();
      cancelFrame = undefined;
      cancelWash?.();
      cancelWash = undefined;
      focusedElement?.removeAttribute("data-setting-focused");
      focusedElement = undefined;
    };

    const highlightElement = (element: HTMLElement, isPrimary: boolean) => {
      if (isPrimary) {
        if (primarySettled) return;
        primarySettled = true;
        observer?.disconnect();
        observer = undefined;
        cancelTimeout?.();
        cancelTimeout = undefined;
        cancelFallbackTimer?.();
        cancelFallbackTimer = undefined;
      }

      cancelFrame?.();
      cancelWash?.();
      focusedElement?.removeAttribute("data-setting-focused");
      clearFocused(container);
      focusedElement = element;

      cancelFrame = afterFrames(1, () => {
        element.scrollIntoView({
          block: "center",
          behavior: prefersReducedMotion() ? "instant" : "smooth"
        });
        element.setAttribute("data-setting-focused", "true");
        cancelWash = after(FOCUS_WASH_MS, () => {
          element.removeAttribute("data-setting-focused");
          if (focusedElement === element) focusedElement = undefined;
        });
      });
    };

    const inspect = (): boolean => {
      const primary = findVisibleAnchor(container, target);
      if (primary !== null) {
        highlightElement(primary, true);
        return true;
      }
      if (fallbackTarget !== null && !fallbackShown && cancelFallbackTimer === undefined) {
        const fallback = findVisibleAnchor(container, fallbackTarget);
        if (fallback !== null) {
          cancelFallbackTimer = after(FALLBACK_SETTLE_MS, () => {
            cancelFallbackTimer = undefined;
            if (primarySettled) return;
            const currentFallback = findVisibleAnchor(container, fallbackTarget);
            if (currentFallback !== null) {
              fallbackShown = true;
              highlightElement(currentFallback, false);
            }
          });
        }
      }
      return false;
    };

    if (inspect()) return cleanup;

    observer = new MutationObserver(() => {
      inspect();
    });
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-setting-anchor", "inert", "aria-hidden"]
    });
    cancelTimeout = after(FOCUS_OBSERVE_TIMEOUT_MS, () => {
      observer?.disconnect();
      observer = undefined;
    });

    return cleanup;
  }, [container, open, tab, target, arrival]);

  return <SettingsFocusContext.Provider value={value}>{children}</SettingsFocusContext.Provider>;
}
