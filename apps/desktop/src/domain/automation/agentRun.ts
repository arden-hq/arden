import { describeCondition } from "@/api/eventCatalog";
import { AUTOMATION_ACTIVITY_TRIGGERS, AUTOMATION_EVENTS } from "@arden-hq/protocol/automations";
import { formatRelativeFromNow } from "@/lib/format/format";
import type { Automation, AutomationTrigger } from "@/api/types";
import {
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_RUN_STATUS,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";

export function formatTrigger(t: AutomationTrigger): string {
  switch (t.type) {
    case AUTOMATION_TRIGGER_TYPE.time:
      if (t.every) {
        const window = t.start && t.end ? ` ${t.start}–${t.end}` : "";
        const days = t.days ? `, ${t.days}` : "";
        return `every ${t.every}${window}${days}`;
      }
      if (t.at) {
        const days = t.days ? `, ${t.days}` : "";
        return `at ${t.at}${days}`;
      }
      return "time";
    case AUTOMATION_TRIGGER_TYPE.event: {
      const label = AUTOMATION_EVENTS[t.event_type].label;
      const lead =
        t.event_type === AUTOMATION_EVENT_TYPE.eventApproaching && t.lead_minutes !== undefined
          ? `, ${t.lead_minutes}m ahead`
          : "";
      const condition = describeCondition(t.condition);
      return `${label}${lead}${condition === null ? "" : `, ${condition}`}`;
    }
    case AUTOMATION_TRIGGER_TYPE.idle:
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(t.idle_minutes);
    case AUTOMATION_TRIGGER_TYPE.count:
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(t.every_n);
  }
}

export function lastCompletedLine(
  automation: Pick<Automation, "last_run_at" | "recent_statuses">
): string | null {
  if (!automation.last_run_at) return null;
  const completed = automation.recent_statuses.find(
    (status) =>
      status === AUTOMATION_RUN_STATUS.completed || status === AUTOMATION_RUN_STATUS.blocked
  );
  return `${completed === AUTOMATION_RUN_STATUS.blocked ? "blocked" : "last success"} ${formatRelativeFromNow(automation.last_run_at)}`;
}
