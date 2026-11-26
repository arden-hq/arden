import type { AutomationRun } from "@arden-hq/protocol/automations";
import { RUN_CHAT_KIND, RUN_OUTPUT_KIND, RUN_STATUS } from "@/domain/automation/automationKinds";

export function runChatSessionId(run: AutomationRun): string | null {
  if (run.status === RUN_STATUS.skipped || run.chat.kind === RUN_CHAT_KIND.none) return null;
  return run.chat.session_id;
}

export function runChatRunId(run: AutomationRun): string | null {
  return run.status !== RUN_STATUS.skipped && run.chat.kind === RUN_CHAT_KIND.chatRun
    ? run.chat.run_id
    : null;
}

export function runResult(run: AutomationRun): string | null {
  if (run.status === RUN_STATUS.skipped) return run.result;
  switch (run.output.kind) {
    case RUN_OUTPUT_KIND.result:
    case RUN_OUTPUT_KIND.resultAndError:
      return run.output.result;
    case RUN_OUTPUT_KIND.none:
    case RUN_OUTPUT_KIND.error:
      return null;
  }
}

export function runError(run: AutomationRun): string | null {
  if (run.status === RUN_STATUS.skipped) return null;
  switch (run.output.kind) {
    case RUN_OUTPUT_KIND.error:
    case RUN_OUTPUT_KIND.resultAndError:
      return run.output.error;
    case RUN_OUTPUT_KIND.none:
    case RUN_OUTPUT_KIND.result:
      return null;
  }
}

export function runEndedAt(run: AutomationRun): string | null {
  return run.status === RUN_STATUS.running ? null : run.ended_at;
}
