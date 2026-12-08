import {
  AUTOMATION_EVENT_LINK,
  automationState,
  type AutomationEventLink,
  type AutomationEventType,
  type AutomationRun,
  type AutomationRunSkip,
  type AutomationSkippedEvent,
  type SkippedAutomationRun
} from "@arden-hq/protocol/automations";
import { previewMarkup } from "@arden-hq/protocol/chat";
import { formatClock } from "@arden-hq/std/time";
import type { Automation } from "@/api/types";
import { lastRunAt } from "@/domain/automation/automationFacts";

export function automationUpdates(
  automations: readonly Automation[],
  failuresListed: ReadonlySet<string>
): Automation[] {
  return automations
    .filter((a) => a.enabled && automationState(a) === "failed" && !failuresListed.has(a.task_id))
    .toSorted((a, b) => (lastRunAt(b) ?? "").localeCompare(lastRunAt(a) ?? ""))
    .slice(0, 4);
}

export const RUN_STAMP_TODAY = "today";

export function runStampParts(iso: string): { day: string; time: string } {
  const date = new Date(iso);
  return {
    day:
      date.toDateString() === new Date().toDateString()
        ? RUN_STAMP_TODAY
        : date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    time: formatClock(date)
  };
}

export const runTitleOf = (iso: string): string => {
  const s = runStampParts(iso);
  return `${s.day} ${s.time}`.trim();
};

export const runChatSessionId = (run: AutomationRun): string | null =>
  run.status === "skipped" || run.chat.kind === "none" ? null : run.chat.session_id;

export const runChatRunId = (run: AutomationRun): string | null =>
  run.status !== "skipped" && run.chat.kind === "chat_run" ? run.chat.run_id : null;

export const runEndedAt = (run: AutomationRun): string | null =>
  run.status === "running" ? null : run.ended_at;

export function runResult(run: AutomationRun): string | null {
  if (run.status === "skipped") return run.result;
  return run.output.kind === "result" || run.output.kind === "result_and_error"
    ? run.output.result
    : null;
}

export function runError(run: AutomationRun): string | null {
  if (run.status === "skipped") return null;
  return run.output.kind === "error" || run.output.kind === "result_and_error"
    ? run.output.error
    : null;
}

export function runSummary(run: AutomationRun, waiting: boolean): string {
  if (run.status === "running") return waiting ? "Reconnect to continue." : "Running.";
  if (run.status === "failed")
    return (
      runError(run) ?? "This run failed without saved error details. Open its Chat to investigate."
    );
  if (run.status === "cancelled") return "Cancelled.";
  if (run.status === "interrupted") return runError(run) ?? "Stopped before it finished.";
  return previewMarkup(runResult(run)) ?? "Finished without a written result.";
}

export const isRunWithEventStarted = (skip: AutomationRunSkip): boolean =>
  skip.run_with_event.kind === "queued" || skip.run_with_event.kind === "started";

export type LedgerEntry =
  | { readonly kind: "run"; readonly run: AutomationRun }
  | {
      readonly kind: "skips";
      readonly key: string;
      readonly runs: readonly [
        SkippedAutomationRun,
        SkippedAutomationRun,
        ...SkippedAutomationRun[]
      ];
    };

export function foldSkips(runs: readonly AutomationRun[]): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let stretch: SkippedAutomationRun[] = [];
  const flush = () => {
    const [first, second, ...rest] = stretch;
    if (first && second)
      entries.push({ kind: "skips", key: `skips-${first.id}`, runs: [first, second, ...rest] });
    else if (first) entries.push({ kind: "run", run: first });
    stretch = [];
  };
  for (const run of runs) {
    if (run.status === "skipped") {
      stretch.push(run);
      continue;
    }
    flush();
    entries.push({ kind: "run", run });
  }
  flush();
  return entries;
}

const EVENT_PREDICATE: Record<AutomationEventType, string> = {
  "chat.quiet": "went quiet",
  "wiki.changed": "changed",
  event_approaching: "is coming up",
  event_ended: "ended",
  "calendar.changed": "changed",
  "email.received": "arrived",
  "github.received": "arrived",
  "gitlab.received": "arrived",
  "linear.received": "arrived",
  "sentry.received": "arrived",
  "vercel.received": "finished",
  "stripe.received": "arrived",
  "imessage.received": "arrived",
  "task.changed": "changed",
  "automation.run_ended": "ended",
  "automation.system_run_ended": "ended",
  "capture.arrived": "was captured",
  "ask.waiting": "is still open",
  "mcp.event": "arrived"
};

export const skippedEventWords = (
  event: AutomationSkippedEvent
): { subject: string; predicate: string } => ({
  subject: event.title,
  predicate: EVENT_PREDICATE[event.event_type]
});

export function checkedBy(
  backend: string,
  localModels: ReadonlyArray<{ readonly id: string; readonly name: string }>
): string {
  if (backend === "llm") return "the Helper";
  if (backend === "endpoint") return "your endpoint";
  return localModels.find((m) => m.id === backend)?.name ?? "the decision model";
}

export function skippedEventTaskId(link: AutomationEventLink): string | undefined {
  switch (link.kind) {
    case AUTOMATION_EVENT_LINK.task:
    case AUTOMATION_EVENT_LINK.task_with_ref:
      return link.item_id;
    case AUTOMATION_EVENT_LINK.none:
    case AUTOMATION_EVENT_LINK.chat:
    case AUTOMATION_EVENT_LINK.memory_page:
    case AUTOMATION_EVENT_LINK.connection_item:
    case AUTOMATION_EVENT_LINK.connection_item_with_page:
      return undefined;
  }
}
