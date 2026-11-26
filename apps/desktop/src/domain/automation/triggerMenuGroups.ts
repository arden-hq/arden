import type { AutomationEventType } from "@arden-hq/protocol/automations";
import { AUTOMATION_EVENT_TYPE } from "@/lib/protocolValues/automations";

interface TriggerMenuGroup {
  readonly id: string;
  readonly label: string;
  readonly events: readonly AutomationEventType[];
}

const GROUPS: readonly TriggerMenuGroup[] = [
  {
    id: "calendar",
    label: "Calendar",
    events: ["event_approaching", "event_ended", "calendar.changed"]
  },
  { id: "inbox", label: "Mail and GitHub", events: ["email.received", "github.received"] },
  {
    id: "work",
    label: "Work",
    events: [
      "chat.quiet",
      "task.changed",
      "capture.arrived",
      "automation.run_ended",
      "wiki.changed"
    ]
  }
];

export function triggerMenuGroups(offered: readonly AutomationEventType[]): {
  readonly groups: readonly TriggerMenuGroup[];
  readonly flat: readonly AutomationEventType[];
} {
  const groups = GROUPS.map((group) => ({
    ...group,
    events: group.events.filter((event) => offered.includes(event))
  })).filter((group) => group.events.length > 1);
  const grouped = new Set(groups.flatMap((group) => group.events));
  return {
    groups,
    flat: offered.filter((event) => !grouped.has(event) && event !== AUTOMATION_EVENT_TYPE.mcpEvent)
  };
}
