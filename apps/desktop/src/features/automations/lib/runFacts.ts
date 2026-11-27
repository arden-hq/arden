import type { AutomationRun } from "@arden-hq/protocol/automations";

export function runChatSessionId(run: AutomationRun): string | null {
  if (run.status === "skipped" || run.chat.kind === "none") return null;
  return run.chat.session_id;
}

export function runChatRunId(run: AutomationRun): string | null {
  return run.status !== "skipped" && run.chat.kind === "chat_run" ? run.chat.run_id : null;
}

export function runResult(run: AutomationRun): string | null {
  if (run.status === "skipped") return run.result;
  switch (run.output.kind) {
    case "result":
    case "result_and_error":
      return run.output.result;
    case "none":
    case "error":
      return null;
  }
}

export function runError(run: AutomationRun): string | null {
  if (run.status === "skipped") return null;
  switch (run.output.kind) {
    case "error":
    case "result_and_error":
      return run.output.error;
    case "none":
    case "result":
      return null;
  }
}

export function runEndedAt(run: AutomationRun): string | null {
  return run.status === "running" ? null : run.ended_at;
}
