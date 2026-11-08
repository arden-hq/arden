import { lazyComponent } from "@/lib/react/lazyComponent";

export const SettingsModal = lazyComponent(() =>
  import("@/features/settings/components/SettingsModal").then((m) => m.SettingsModal)
);

export function prefetchSettingsWhenIdle(): () => void {
  const warm = () => {
    void SettingsModal.prefetch().catch(() => undefined);
  };
  const idle = window.requestIdleCallback;
  if (typeof idle === "function") {
    const handle = idle(warm, { timeout: 2_000 });
    return () => window.cancelIdleCallback?.(handle);
  }
  const timer = window.setTimeout(warm, 1_000);
  return () => window.clearTimeout(timer);
}
