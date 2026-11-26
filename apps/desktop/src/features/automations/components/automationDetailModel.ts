import { sessionById } from "@/stores/session-sets";
import { cancelRun } from "@/api/chat";
import { isInternalAutomation } from "@/domain/automation/automationFilters";
import { triggerSummary, scheduleFromTrigger } from "@/domain/automation/triggerSchedule";
import type { AutomationLedger } from "@/features/automations/hooks/useAutomationLedger";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import type { MenuEntry } from "@/lib/menu/model";
import type { SessionListItem } from "@arden-hq/protocol";
import type {
  Automation,
  AutomationRun,
  AutomationWaitingOn,
  SystemAutomationSettings
} from "@arden-hq/protocol/automations";
import { AUTOMATION_RUN_STATUS, AUTOMATION_WAITING_ON } from "@/lib/protocolValues/automations";
import { runChatRunId, runChatSessionId, runEndedAt } from "@/features/automations/lib/runFacts";
import { LEDGER_ENTRY_KIND } from "@/features/automations/lib/skippedRuns";

export function groupLabel(automation: Automation | null): string {
  if (!automation) return "automations / new";
  if (isInternalAutomation(automation)) return "automations / system";
  return "automations / yours";
}

export function runMenuEntries({
  run: menuRun,
  runTitle,
  sessions,
  mutable,
  onOpenRunChannel,
  onOpenResult,
  onStopFailed
}: {
  run: AutomationRun;
  runTitle: string;
  sessions: readonly SessionListItem[];
  mutable: boolean;
  onOpenRunChannel: ((sessionId: string) => void) | undefined;
  onOpenResult: ((run: AutomationRun, runTitle: string) => void) | undefined;
  onStopFailed: (error: unknown) => void;
}): MenuEntry[] {
  const sessionId = runChatSessionId(menuRun);
  const chatRunId = runChatRunId(menuRun);
  const publicRef =
    sessionId === null ? null : (sessionById(sessions, sessionId)?.public_ref ?? null);
  return [
    ...(sessionId && onOpenRunChannel
      ? [{ id: "open-channel", label: "Open chat", run: () => onOpenRunChannel(sessionId) }]
      : []),
    ...(onOpenResult
      ? [{ id: "open-result", label: "Open result", run: () => onOpenResult(menuRun, runTitle) }]
      : []),
    ...(publicRef !== null
      ? [
          { id: "divider:copy", type: "separator" as const },
          copyLinkEntry({ kind: "session", session_ref: publicRef })
        ]
      : []),
    ...(menuRun.status === AUTOMATION_RUN_STATUS.running && (chatRunId || sessionId)
      ? [
          { id: "divider:stop", type: "separator" as const },
          {
            id: "stop",
            label: "Stop",
            disabled: !mutable,
            run: () => {
              cancelRun(chatRunId, sessionId).catch(onStopFailed);
            }
          }
        ]
      : [])
  ];
}

export function systemNote(system: SystemAutomationSettings): string {
  const changes = [
    "when it runs",
    ...(system.settable.includes("model") ? ["its model"] : []),
    ...(system.settable.includes("prompt") ? ["its instructions"] : [])
  ];
  const last = changes.pop();
  return `Built in. You can change ${changes.length === 0 ? last : `${changes.join(", ")} and ${last}`}, or pause it.`;
}

export function defaultTriggerSummary(system: SystemAutomationSettings): string {
  const [first, ...rest] = system.default_triggers;
  if (first === undefined) return "None";
  return triggerSummary({ ...scheduleFromTrigger(first), otherTriggers: rest });
}

export function ledgerKeyOf({
  runs,
  runsError,
  ledger
}: Pick<AutomationLedger, "runs" | "runsError" | "ledger">): string {
  if (runs === null) return "loading";
  if (runsError) return `error:${runsError}`;
  return (
    ledger
      .map((entry) =>
        entry.kind === LEDGER_ENTRY_KIND.skips
          ? `${entry.key}:${entry.runs.length}`
          : `run:${entry.run.id}:${entry.run.status}:${runEndedAt(entry.run) ?? ""}`
      )
      .join("|") || "empty"
  );
}

export function stopTargetOf(
  liveRun: AutomationRun | null,
  executionSessionId: string | null | undefined
): { runId: string; sessionId: null } | { runId: null; sessionId: string } | null {
  const liveRunId = liveRun === null ? null : runChatRunId(liveRun);
  if (liveRunId) return { runId: liveRunId, sessionId: null };
  const sessionId = (liveRun === null ? null : runChatSessionId(liveRun)) ?? executionSessionId;
  return sessionId ? { runId: null, sessionId } : null;
}

export function runButtonLabel({
  state,
  waitingOn,
  canStop,
  stopping
}: {
  state: RunButtonLabelState;
  waitingOn: AutomationWaitingOn | null;
  canStop: boolean;
  stopping: boolean;
}): string {
  if (state === RUN_BUTTON_LABEL_STATE.completed) return "Completed";
  if (waitingOn === AUTOMATION_WAITING_ON.approval) return "Review";
  if (waitingOn === AUTOMATION_WAITING_ON.connection) return "Reconnect";
  if (state === RUN_BUTTON_LABEL_STATE.idle) return "Run now";
  if (!canStop) return "Running";
  return stopping ? "Stopping" : "Stop";
}

export const RUN_BUTTON_LABEL_STATE = {
  completed: "completed",
  running: "running",
  idle: "idle"
} as const;
type RunButtonLabelState = (typeof RUN_BUTTON_LABEL_STATE)[keyof typeof RUN_BUTTON_LABEL_STATE];
