import { previewMarkup } from "@arden-hq/protocol/chat";
import type { AutomationRun } from "@/api/types";
import { AUTOMATION_RUN_STATUS } from "@/lib/protocolValues/automations";
import { runError, runResult } from "@/features/automations/lib/runFacts";

export function runSummary(run: AutomationRun, waiting: boolean): string {
  const status = run.status;
  if (status === AUTOMATION_RUN_STATUS.running && waiting) return "Reconnect to continue.";
  if (status === AUTOMATION_RUN_STATUS.running) return "Running.";
  if (status === AUTOMATION_RUN_STATUS.failed)
    return (
      runError(run) ?? "This run failed without saved error details. Open its Chat to investigate."
    );
  if (status === AUTOMATION_RUN_STATUS.cancelled) return "Cancelled.";
  if (status === AUTOMATION_RUN_STATUS.interrupted)
    return runError(run) ?? "Stopped before it finished.";
  return previewMarkup(runResult(run)) ?? "Finished without a written result.";
}
