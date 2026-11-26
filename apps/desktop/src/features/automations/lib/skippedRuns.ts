import { RUN_STATUS, RUN_WITH_EVENT_KIND } from "@/domain/automation/automationKinds";
import type { ValueTable } from "@/lib/valueTable";
import {
  AUTOMATION_EVENT_LINK,
  type AutomationEventType,
  type AutomationRun,
  type AutomationRunSkip,
  type AutomationSkippedEvent,
  type SkippedAutomationRun
} from "@arden-hq/protocol/automations";
import { AUTOMATION_RUN_SKIP_BACKEND } from "@/lib/protocolValues/automations";

type SkippedRun = SkippedAutomationRun;

function isSkipped(run: AutomationRun): run is SkippedRun {
  return run.status === RUN_STATUS.skipped;
}

export function isRunWithEventStarted(skip: AutomationRunSkip): boolean {
  return (
    skip.run_with_event.kind === RUN_WITH_EVENT_KIND.queued ||
    skip.run_with_event.kind === RUN_WITH_EVENT_KIND.started
  );
}

export type LedgerEntry =
  | { readonly kind: "run"; readonly run: AutomationRun }
  | {
      readonly kind: "skips";
      readonly key: string;
      readonly runs: readonly [SkippedRun, SkippedRun, ...SkippedRun[]];
    };

export const LEDGER_ENTRY_KIND: ValueTable<LedgerEntry["kind"]> = { run: "run", skips: "skips" };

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
  "space.proposal_review_requested": "needs review",
  "mcp.event": "arrived"
};

export function skippedEventWords(event: AutomationSkippedEvent): {
  subject: string;
  predicate: string;
} {
  return { subject: event.title, predicate: EVENT_PREDICATE[event.event_type] };
}

export const SKIP_ACTION = {
  runWithEvent: "run_with_event",
  openRun: "open_run",
  openChat: "open_chat",
  openPage: "open_page",
  openTask: "open_task",
  openItem: "open_item"
} as const;
export type SkipAction = (typeof SKIP_ACTION)[keyof typeof SKIP_ACTION];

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
    case RUN_WITH_EVENT_KIND.notAsked:
    case RUN_WITH_EVENT_KIND.cancelled:
      return ["run_with_event"];
    case RUN_WITH_EVENT_KIND.queued:
      return [];
    case RUN_WITH_EVENT_KIND.started:
      return ["open_run"];
  }
}

export function checkedBy(
  backend: string,
  localModels: ReadonlyArray<{ readonly id: string; readonly name: string }>
): string {
  if (backend === AUTOMATION_RUN_SKIP_BACKEND.llm) return "the Helper";
  if (backend === AUTOMATION_RUN_SKIP_BACKEND.endpoint) return "your endpoint";
  return localModels.find((model) => model.id === backend)?.name ?? "the decision model";
}
