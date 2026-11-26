import { notchDecisionsBridge, notchListeningBridge } from "@/lib/desktop/bridge";
import { tellDecision } from "@/actions/decisions";
import type { DecisionAttempt, DecisionPhase } from "@/stores/decision-receipts";
import { useSubscription } from "@/lib/react/useSubscription";

export function applyNotchDecision(value: unknown): void {
  const decision = notchDecision(value);
  if (decision !== undefined) tellDecision(decision.phase, decision.attempt);
}

export function useNotchDecisions(): void {
  useSubscription(() => {
    const stop = notchDecisionsBridge()?.(applyNotchDecision);
    notchListeningBridge()?.();
    return stop;
  }, []);
}

function notchDecision(
  value: unknown
): { readonly phase: DecisionPhase; readonly attempt: DecisionAttempt } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const phase = Reflect.get(value, "phase");
  const attempt = Reflect.get(value, "attempt");
  const runId = Reflect.get(value, "runId");
  const toolId = Reflect.get(value, "toolId");
  const sessionId = Reflect.get(value, "sessionId");
  const askedAt = Reflect.get(value, "askedAt");
  if (phase !== "start" && phase !== "answered" && phase !== "failed") return undefined;
  if (!filled(attempt) || !filled(runId) || !filled(toolId)) return undefined;
  if (sessionId !== undefined && !filled(sessionId)) return undefined;
  if (askedAt !== undefined && !filled(askedAt)) return undefined;
  return {
    phase,
    attempt: {
      address: {
        kind: "approval",
        runId,
        toolId,
        askedAt: askedAt ?? null
      },
      sessionId,
      attempt
    }
  };
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
