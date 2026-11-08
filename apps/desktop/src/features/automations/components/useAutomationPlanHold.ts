import { useTimeTicker } from "@/hooks/useTimeTicker";
import { automationPlanHold, resetPhrase } from "@/lib/planLimits";
import { usePlanLimitsStore } from "@/stores/plan-limits";

export function useAutomationPlanHold(automationId: string | null): string | undefined {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const settings = usePlanLimitsStore((state) => state.settings);
  const now = useTimeTicker(60000);
  if (automationId === null) return undefined;
  const until = automationPlanHold(plan, settings, automationId, now);
  return until === undefined ? undefined : resetPhrase(until, now);
}
