import { whenIdle } from "@/lib/dom/schedule";
import { lazyComponent } from "@/lib/react/lazyComponent";

export const SettingsModal = lazyComponent(() =>
  import("@/features/settings/components/SettingsModal").then((m) => m.SettingsModal)
);

export function prefetchSettingsWhenIdle(): () => void {
  const warm = () => {
    void SettingsModal.prefetch().catch(() => undefined);
  };
  return whenIdle(warm, { timeoutMs: 2_000, fallbackMs: 1_000 });
}
