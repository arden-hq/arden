import { describeCondition } from "@/api/eventCatalog";
import { AUTOMATION_ACTIVITY_TRIGGERS, AUTOMATION_EVENTS } from "@arden-hq/protocol/automations";
import { formatRelativeFromNow } from "@/lib/format/format";
import type { Automation, AutomationTrigger } from "@/api/types";

export function formatTrigger(t: AutomationTrigger): string {
  switch (t.type) {
    case "time":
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
    case "event": {
      const label = AUTOMATION_EVENTS[t.event_type].label;
      const lead =
        t.event_type === "event_approaching" && t.lead_minutes !== undefined
          ? `, ${t.lead_minutes}m ahead`
          : "";
      const condition = describeCondition(t.condition);
      return `${label}${lead}${condition === null ? "" : `, ${condition}`}`;
    }
    case "idle":
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(t.idle_minutes);
    case "count":
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(t.every_n);
  }
}

export function lastCompletedLine(
  automation: Pick<Automation, "last_run_at" | "recent_statuses">
): string | null {
  if (!automation.last_run_at) return null;
  const completed = automation.recent_statuses.find(
    (status) => status === "completed" || status === "blocked"
  );
  return `${completed === "blocked" ? "blocked" : "last success"} ${formatRelativeFromNow(automation.last_run_at)}`;
}
