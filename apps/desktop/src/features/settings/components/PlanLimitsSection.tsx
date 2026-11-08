import { SettingsRows } from "@/components/layout/SettingsRows";
import { upperFirst } from "@arden-hq/std/text";
import type { JSX } from "react";
import type { PlanWindow } from "@arden-hq/protocol/runs";
import { effectiveBackgroundLimit } from "@arden-hq/protocol/settings";
import { Button } from "@/components/ui/Button";
import { Meter, MeterField } from "@/components/ui/Meter";
import { Slider } from "@/components/ui/Slider";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { creditBalance, resetPhrase, windowName } from "@/lib/planLimits";
import { editPlanLimits, updatePlanLimits, usePlanLimitsStore } from "@/stores/plan-limits";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "@/features/settings/components/SettingsPage";

const ARDEN_STOPS = [80, 90, 95, 100, null] as const;
const BACKGROUND_STOPS = [50, 60, 70, 80, 90, 95, 100, null] as const;

function stopIndex(percent: number | null, stops: readonly (number | null)[]): number {
  if (percent === null) return stops.length - 1;
  return stops.reduce<number>(
    (at, stop, index) => (stop !== null && stop <= percent ? index : at),
    0
  );
}

const stopName = (stop: number | null, never: string): string =>
  stop === null ? never : `${stop}%`;

function WindowRow({ window, now }: { window: PlanWindow; now: number }): JSX.Element {
  const used = Math.min(100, Math.round(window.used_percent));
  const reach = window.pace.reaches_limit_at;
  return (
    <SettingsSettingRow
      title={`${upperFirst(windowName(window))} limit`}
      detail={
        <>
          Resets {resetPhrase(window.resets_at, now)}
          {reach !== null && (
            <span className="usage-plan-warn">
              , at this pace, reaches your {window.pace.limit_percent}% limit{" "}
              {resetPhrase(reach, now)}
            </span>
          )}
        </>
      }
      control={
        <MeterField
          className="usage-plan-level"
          readout={used >= 100 ? "Used up" : `${used}% used`}
        >
          <Meter
            value={used}
            tone="level"
            role="meter"
            label={`${upperFirst(windowName(window))} limit used`}
          />
        </MeterField>
      }
    />
  );
}

export function PlanLimitsSection(): JSX.Element | null {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const planHint = usePlanLimitsStore((state) => {
    if (state.report === null)
      return state.reportFailed
        ? "Couldn’t read your plan. Arden tries again every minute."
        : "Reading your plan…";
    return "Connect Codex to see your plan.";
  });
  const settings = usePlanLimitsStore((state) => state.settings);
  const now = useTimeTicker(60_000);
  if (settings === null) return null;
  const arden = settings.ardenLimitPercent;
  const background = effectiveBackgroundLimit(settings);
  const follows = background !== settings.backgroundLimitPercent;
  const keepGoing =
    settings.keepGoingUntil !== null && Date.parse(settings.keepGoingUntil) > now
      ? settings.keepGoingUntil
      : null;
  return (
    <Section
      label="Plan and credits"
      meta={plan?.plan ? `ChatGPT ${upperFirst(plan.plan)} through Codex` : undefined}
    >
      <SettingsRows>
        {plan === undefined ? (
          <SettingsSettingRow title="Plan" detail={planHint} control={null} />
        ) : (
          plan.windows.map((window) => (
            <WindowRow key={window.window_seconds} window={window} now={now} />
          ))
        )}
        {plan !== undefined && (
          <SettingsSettingRow
            title="Codex credits"
            control={
              <span className="usage-plan-value">
                {plan.credits === null ? "Not reported" : creditBalance(plan.credits)}
              </span>
            }
          />
        )}
        {keepGoing !== null && arden !== null && (
          <SettingsSettingRow
            title={`Chats are going past ${arden}%`}
            detail={`Until ${resetPhrase(keepGoing, now)}`}
            control={
              <Button
                size="sm"
                variant="quiet"
                onClick={() => void updatePlanLimits({ keepGoingUntil: null })}
              >
                Stop at {arden}%
              </Button>
            }
          />
        )}
        <SettingsSettingRow
          title="Arden stops at"
          control={
            <Slider
              label="Arden stops at"
              value={stopIndex(arden, ARDEN_STOPS)}
              stops={ARDEN_STOPS.map((stop) => stopName(stop, "Never stop"))}
              onChange={(index) => {
                const stop = ARDEN_STOPS[index];
                if (stop !== undefined) editPlanLimits({ ardenLimitPercent: stop });
              }}
            />
          }
        />
        <SettingsSettingRow
          title="Background work pauses at"
          detail={follows ? `Follows the Arden limit (${background}%)` : undefined}
          control={
            <Slider
              label="Background work pauses at"
              value={stopIndex(settings.backgroundLimitPercent, BACKGROUND_STOPS)}
              stops={BACKGROUND_STOPS.map((stop) => stopName(stop, "Never pause"))}
              onChange={(index) => {
                const stop = BACKGROUND_STOPS[index];
                if (stop !== undefined) editPlanLimits({ backgroundLimitPercent: stop });
              }}
            />
          }
        />
      </SettingsRows>
    </Section>
  );
}
