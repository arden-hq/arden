import { previewMarkup } from "@arden-hq/protocol/chat";
import type { AutomationRun } from "@/api/types";

export function runSummary(run: AutomationRun, waiting: boolean): string {
  const status = run.status;
  if (status === "running" && waiting) return "Reconnect to continue.";
  if (status === "running") return "Running.";
  if (status === "failed")
    return (
      run.error ?? "This run failed without saved error details. Open its Chat to investigate."
    );
  if (status === "cancelled") return "Cancelled.";
  if (status === "interrupted") return run.error ?? "Stopped before it finished.";
  return previewMarkup(run.result) ?? "Finished without a written result.";
}
