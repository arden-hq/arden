import type { ValueTable } from "@/lib/valueTable";
import type {
  AutomationEventType,
  AutomationRunSkip,
  AutomationSkippedEvent
} from "@arden-hq/protocol/automations";
import type { AutomationRun } from "@/api/types";
import {
  AUTOMATION_EVENT_LINK_KIND,
  AUTOMATION_RUN_SKIP_BACKEND
} from "@/lib/protocolValues/automations";

type SkippedRun = AutomationRun & { readonly skipped: AutomationRunSkip };

function isSkipped(run: AutomationRun): run is SkippedRun {
  return run.skipped !== null;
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
  const run = ranActions(skip.ran);
  const link = skip.event.link;
  if (link === null) return run;
  switch (link.kind) {
    case AUTOMATION_EVENT_LINK_KIND.chat:
      return [...run, "open_chat"];
    case AUTOMATION_EVENT_LINK_KIND.memoryPage:
      return [...run, "open_page"];
    case AUTOMATION_EVENT_LINK_KIND.task:
      return [...run, "open_task"];
    case AUTOMATION_EVENT_LINK_KIND.connectionItem:
      return link.url === null ? run : [...run, "open_item"];
  }
}

function ranActions(ran: AutomationRunSkip["ran"]): SkipAction[] {
  if (ran === null) return ["run_with_event"];
  return ran.run_id === null ? [] : ["open_run"];
}

export function checkedBy(
  backend: string,
  localModels: ReadonlyArray<{ readonly id: string; readonly name: string }>
): string {
  if (backend === AUTOMATION_RUN_SKIP_BACKEND.llm) return "the Helper";
  if (backend === AUTOMATION_RUN_SKIP_BACKEND.endpoint) return "your endpoint";
  return localModels.find((model) => model.id === backend)?.name ?? "the decision model";
}
