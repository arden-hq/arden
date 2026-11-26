import type { JSX } from "react";
import { LIMIT_SETTINGS_CHANGE, TOKEN_CAP } from "@arden-hq/protocol/settings";
import { planStop } from "@/lib/planLimits";
import { updatePlanLimits } from "@/stores/plan-limits";
import type { PlanLimits } from "@/features/automations/hooks/useRunSetupReads";
import { Activity01, Target } from "@/components/icons";
import { compactCount } from "@arden-hq/std/count";
import { TOKEN_CAP_CHOICES } from "@/domain/run/tokenCaps";
import { SetupMenuRow } from "./AutomationSetupRows";

const PAUSE_CHOICES = [30, 40, 50, 60] as const;

export function AutomationPlanLimitRows({
  automationId,
  limits,
  mutable
}: {
  automationId: string;
  limits: PlanLimits;
  mutable: boolean;
}): JSX.Element {
  const { background, pauseAt, cap } = limits;
  const ownPause = pauseAt !== null && (background === null || pauseAt < background);
  const backgroundValue = background === null ? "Never" : `${background}%`;
  const pauseValue = ownPause ? `${pauseAt}%` : `With background (${backgroundValue})`;
  const capValue = cap === null ? "No cap" : compactCount(cap);
  const save = (next: { pauseAtPercent: number | null; maxTokensPerRun: number | null }) =>
    void updatePlanLimits([
      {
        kind: LIMIT_SETTINGS_CHANGE.automationLimit,
        automation: automationId,
        value: {
          pause: planStop(next.pauseAtPercent),
          cap:
            next.maxTokensPerRun === null
              ? { kind: TOKEN_CAP.uncapped }
              : { kind: TOKEN_CAP.capped, tokens: next.maxTokensPerRun }
        }
      }
    ]);

  return (
    <>
      <SetupMenuRow
        icon={Activity01}
        label="Plan limit"
        value={pauseValue}
        title={pauseValue}
        set={ownPause}
        menuLabel="Automation plan limit"
        disabled={!mutable}
        entries={[
          {
            id: "same",
            label: `Same as background (${backgroundValue})`,
            checked: pauseAt === null,
            run: () => {
              if (pauseAt !== null) save({ pauseAtPercent: null, maxTokensPerRun: cap });
            }
          },
          ...PAUSE_CHOICES.map((percent) => ({
            id: String(percent),
            label: `${percent}%`,
            checked: pauseAt === percent,
            disabled: background !== null && percent >= background,
            run: () => {
              if (pauseAt !== percent) save({ pauseAtPercent: percent, maxTokensPerRun: cap });
            }
          }))
        ]}
      />
      <SetupMenuRow
        icon={Target}
        label="Most per run"
        value={capValue}
        title={capValue}
        set={cap !== null}
        menuLabel="Most tokens per run"
        disabled={!mutable}
        entries={[
          {
            id: "none",
            label: "No cap",
            checked: cap === null,
            run: () => {
              if (cap !== null) save({ pauseAtPercent: pauseAt, maxTokensPerRun: null });
            }
          },
          ...TOKEN_CAP_CHOICES.map((count) => ({
            id: String(count),
            label: compactCount(count),
            hint: "A run that reaches it stops",
            checked: cap === count,
            run: () => {
              if (cap !== count) save({ pauseAtPercent: pauseAt, maxTokensPerRun: count });
            }
          }))
        ]}
      />
    </>
  );
}
