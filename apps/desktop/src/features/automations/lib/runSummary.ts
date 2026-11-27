import { previewMarkup } from "@arden-hq/protocol/chat";
import type { AutomationRun } from "@/api/types";
import { runError, runResult } from "@/features/automations/lib/runFacts";

export function runSummary(run: AutomationRun, waiting: boolean): string {
  const status = run.status;
  if (status === "running" && waiting) return "Reconnect to continue.";
  if (status === "running") return "Running.";
  if (status === "failed")
    return (
      runError(run) ?? "This run failed without saved error details. Open its Chat to investigate."
    );
  if (status === "cancelled") return "Cancelled.";
  if (status === "interrupted") return runError(run) ?? "Stopped before it finished.";
  return previewMarkup(runResult(run)) ?? "Finished without a written result.";
}
