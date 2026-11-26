import type { AutomationHistory, AutomationOldCondition } from "@arden-hq/protocol/automations";
import {
  hasOldCondition,
  triggerHeadline,
  type Schedule,
  SCHEDULE_KIND
} from "@/domain/automation/triggerSchedule";
import { compactCount, quoted } from "@arden-hq/std/count";
import { AUTOMATION_HISTORY } from "@/lib/protocolValues/automations";

export const RUN_SETUP_GROUP = {
  when: "when",
  where: "where",
  how: "how",
  limits: "limits"
} as const;
export type RunSetupGroup = (typeof RUN_SETUP_GROUP)[keyof typeof RUN_SETUP_GROUP];

export interface SummaryPart {
  readonly text: string;
  readonly set: boolean;
}

export function whereSummary({
  chat,
  ownChat,
  history
}: {
  chat: string;
  ownChat: boolean;
  history: AutomationHistory;
}): SummaryPart[] {
  return [
    { text: chat, set: !ownChat },
    history === AUTOMATION_HISTORY.fresh
      ? { text: "Starts fresh", set: false }
      : { text: "Reads the chat", set: true }
  ];
}

export function howSummary({
  model,
  modelSet,
  actionMode
}: {
  model: string;
  modelSet: boolean;
  actionMode: string | undefined;
}): SummaryPart[] {
  return [
    { text: model, set: modelSet },
    ...(actionMode === undefined ? [] : [{ text: actionMode, set: false }])
  ];
}

export function limitsSummary({
  background,
  pauseAt,
  cap
}: {
  background: number | null;
  pauseAt: number | null;
  cap: number | null;
}): SummaryPart[] {
  const own = pauseAt !== null && (background === null || pauseAt < background);
  const pause = own ? pauseAt : background;
  return [
    { text: pause === null ? "No plan stop" : `${pause}% of plan`, set: own },
    ...(cap === null ? [] : [{ text: `${compactCount(cap)} per run`, set: true }])
  ];
}

export function whenOpenNote(triggerCount: number): string | undefined {
  return triggerCount > 1 ? "Runs when any trigger fires" : undefined;
}

export function triggerRowValue(row: Schedule, old: AutomationOldCondition | undefined): string {
  if (row.kind !== SCHEDULE_KIND.event) return triggerHeadline(row);
  const sentence = row.runOnlyIf.trim();
  const parts = [
    ...(sentence === "" ? [] : [quoted(sentence)]),
    ...(hasOldCondition(row) && old !== undefined ? [old.words] : [])
  ];
  return parts.length === 0 ? triggerHeadline(row) : parts.join(" and ");
}

export interface RunSetupOpen {
  readonly group: RunSetupGroup | undefined;
  readonly trigger: number | undefined;
}

export const ALL_CLOSED: RunSetupOpen = { group: undefined, trigger: undefined };

export function toggleGroup(state: RunSetupOpen, group: RunSetupGroup): RunSetupOpen {
  if (state.group === group) return ALL_CLOSED;
  return { group, trigger: group === RUN_SETUP_GROUP.when ? 0 : undefined };
}

export function toggleTrigger(state: RunSetupOpen, index: number): RunSetupOpen {
  return { group: "when", trigger: state.trigger === index ? undefined : index };
}

export function afterTriggerRemoved(
  state: RunSetupOpen,
  index: number,
  countAfter: number
): RunSetupOpen {
  if (state.trigger === undefined) return state;
  if (state.trigger > index) return { ...state, trigger: state.trigger - 1 };
  if (state.trigger === index) return { ...state, trigger: Math.min(index, countAfter - 1) };
  return state;
}

export function afterTriggerAdded(countAfter: number): RunSetupOpen {
  return { group: "when", trigger: countAfter - 1 };
}
