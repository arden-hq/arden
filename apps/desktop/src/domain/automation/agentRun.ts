import { LAST_RUN_KIND } from "@/domain/automation/automationKinds";
import { describeCondition } from "@/api/eventCatalog";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  TRIGGER_STATE,
  type TimeTriggerSchedule
} from "@arden-hq/protocol/automations";
import { formatRelativeFromNow } from "@/lib/format/format";
import type { Automation, AutomationTrigger } from "@/api/types";
import {
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_RUN_STATUS,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";

function formatTimeTrigger(schedule: TimeTriggerSchedule): string {
  switch (schedule.kind) {
    case TRIGGER_STATE.interval: {
      const window =
        schedule.window.kind === TRIGGER_STATE.between
          ? ` ${schedule.window.start}–${schedule.window.end}`
          : "";
      const days = schedule.days.kind === TRIGGER_STATE.days ? `, ${schedule.days.days}` : "";
      return `every ${schedule.every}${window}${days}`;
    }
    case TRIGGER_STATE.daily:
      return `at ${schedule.at}, ${schedule.days}`;
    case TRIGGER_STATE.next:
    case TRIGGER_STATE.once:
      return `at ${schedule.at}`;
  }
}

export function formatTrigger(t: AutomationTrigger): string {
  switch (t.type) {
    case AUTOMATION_TRIGGER_TYPE.time:
      return formatTimeTrigger(t.schedule);
    case AUTOMATION_TRIGGER_TYPE.event: {
      const label = AUTOMATION_EVENTS[t.event_type].label;
      const lead =
        t.event_type === AUTOMATION_EVENT_TYPE.eventApproaching &&
        t.lead.kind === TRIGGER_STATE.minutes
          ? `, ${t.lead.minutes}m ahead`
          : "";
      const condition =
        t.condition.kind === TRIGGER_STATE.old ? describeCondition(t.condition.condition) : null;
      return `${label}${lead}${condition === null ? "" : `, ${condition}`}`;
    }
    case AUTOMATION_TRIGGER_TYPE.idle:
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(t.idle_minutes);
    case AUTOMATION_TRIGGER_TYPE.count:
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(t.every_n);
  }
}

export function lastCompletedLine(
  automation: Pick<Automation, "last_run" | "recent_statuses">
): string | null {
  const lastRun = automation.last_run;
  if (lastRun.kind !== LAST_RUN_KIND.ran) return null;
  const completed = automation.recent_statuses.find(
    (status) =>
      status === AUTOMATION_RUN_STATUS.completed || status === AUTOMATION_RUN_STATUS.blocked
  );
  return `${completed === AUTOMATION_RUN_STATUS.blocked ? "blocked" : "last success"} ${formatRelativeFromNow(lastRun.at)}`;
}
