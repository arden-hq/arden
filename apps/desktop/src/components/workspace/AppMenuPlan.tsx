import type { JSX } from "react";
import { Meter, MeterField } from "@/components/ui/Meter";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { resetPhrase, stopPercent, windowName } from "@/lib/planLimits";
import { usePlanLimitsStore } from "@/stores/plan-limits";

export function AppMenuPlan({ onOpen }: { onOpen: () => void }): JSX.Element | null {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const arden = usePlanLimitsStore((state) =>
    state.settings === null ? null : stopPercent(state.settings.ardenLimit)
  );
  const now = useTimeTicker(60_000);
  if (plan === undefined || plan.windows.length === 0) return null;
  return (
    <>
      {plan.windows.map((window) => {
        const used = Math.min(100, Math.round(window.used_percent));
        const stopped = arden !== null && used >= arden;
        return (
          <ContextMenuItem
            key={window.window_seconds}
            role="menuitem"
            tabIndex={-1}
            rich
            onClick={onOpen}
          >
            <MeterField
              label={`Codex ${windowName(window)}`}
              readout={used >= 100 ? "Used up" : `${used}%`}
            >
              <Meter
                value={used}
                tone="level"
                role="meter"
                label={`Codex ${windowName(window)} limit used`}
              />
            </MeterField>
            <span className="text-muted text-xs whitespace-nowrap">
              {stopped && used < 100 ? "Arden stopped. " : ""}Resets{" "}
              {resetPhrase(window.resets_at, now)}
            </span>
          </ContextMenuItem>
        );
      })}
      <div
        className="flex-none h-0 mt-[calc(-1*var(--list-gap))] border-0 bg-none"
        role="separator"
      />
    </>
  );
}
