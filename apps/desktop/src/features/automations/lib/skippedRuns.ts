import {
  AUTOMATION_EVENT_LINK,
  type AutomationEventType,
  type AutomationRun,
  type AutomationRunSkip,
  type AutomationSkippedEvent,
  type SkippedAutomationRun
} from "@arden-hq/protocol/automations";

type SkippedRun = SkippedAutomationRun;

function isSkipped(run: AutomationRun): run is SkippedRun {
  return run.status === "skipped";
}

export function isRunWithEventStarted(skip: AutomationRunSkip): boolean {
  return skip.run_with_event.kind === "queued" || skip.run_with_event.kind === "started";
}

export type LedgerEntry =
  | { readonly kind: "run"; readonly run: AutomationRun }
  | {
      readonly kind: "skips";
      readonly key: string;
      readonly runs: readonly [SkippedRun, SkippedRun, ...SkippedRun[]];
    };

export function foldSkips(runs: readonly AutomationRun[]): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let stretch: SkippedRun[] = [];
  const close = () => {
    const [first, second, ...rest] = stretch;
    if (first !== undefined && second !== undefined)
      entries.push({ kind: "skips", key: `skips-${first.id}`, runs: [first, second, ...rest] });
    else if (first !== undefined) entries.push({ kind: "run", run: first });
    stretch = [];
  };
  for (const run of runs) {
    if (isSkipped(run)) {
      stretch.push(run);
      continue;
    }
    close();
    entries.push({ kind: "run", run });
  }
  close();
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
  "task.changed": "changed",
  "automation.run_ended": "ended",
  "automation.system_run_ended": "ended",
  "capture.arrived": "was captured",
  "ask.waiting": "is still open",
  "mcp.event": "arrived"
};

export function skippedEventWords(event: AutomationSkippedEvent): {
  subject: string;
  predicate: string;
} {
  return { subject: event.title, predicate: EVENT_PREDICATE[event.event_type] };
}

export type SkipAction =
  | "run_with_event"
  | "open_run"
  | "open_chat"
  | "open_page"
  | "open_task"
  | "open_item";

export function skipActions(skip: AutomationRunSkip): SkipAction[] {
  const run = ranActions(skip.run_with_event);
  const link = skip.event.link;
  switch (link.kind) {
    case AUTOMATION_EVENT_LINK.none:
    case AUTOMATION_EVENT_LINK.connection_item:
      return run;
    case AUTOMATION_EVENT_LINK.chat:
      return [...run, "open_chat"];
    case AUTOMATION_EVENT_LINK.memory_page:
      return [...run, "open_page"];
    case AUTOMATION_EVENT_LINK.task:
      return [...run, "open_task"];
    case AUTOMATION_EVENT_LINK.connection_item_with_page:
      return [...run, "open_item"];
  }
}

function ranActions(runWithEvent: AutomationRunSkip["run_with_event"]): SkipAction[] {
  switch (runWithEvent.kind) {
    case "not_asked":
    case "cancelled":
      return ["run_with_event"];
    case "queued":
      return [];
    case "started":
      return ["open_run"];
  }
}

export function checkedBy(
  backend: string,
  localModels: ReadonlyArray<{ readonly id: string; readonly name: string }>
): string {
  if (backend === "llm") return "the Helper";
  if (backend === "endpoint") return "your endpoint";
  return localModels.find((model) => model.id === backend)?.name ?? "the decision model";
}
