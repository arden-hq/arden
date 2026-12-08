import {
  AUTOMATION_EVENTS,
  PROACTIVE_EVENTS,
  SYSTEM_TRIGGER_SCOPE,
  isProactiveEventType,
  type AutomationEventType,
  type SystemTriggerScope
} from "@arden-hq/protocol/automations";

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
  {
    id: "inbox",
    label: "Messages and notifications",
    events: [
      "email.received",
      "github.received",
      "gitlab.received",
      "linear.received",
      "sentry.received",
      "vercel.received",
      "stripe.received",
      "imessage.received"
    ]
  },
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

export interface TriggerScopeChoices {
  readonly includeTimeAndActivity: boolean;
  readonly offered: readonly AutomationEventType[];
  readonly internal: readonly AutomationEventType[];
  readonly includeMcpEvents: boolean;
}

export function triggerChoicesForScope(
  catalog: readonly AutomationEventType[],
  scope: SystemTriggerScope
): TriggerScopeChoices {
  if (scope === SYSTEM_TRIGGER_SCOPE.item_events) {
    const offered = catalog.filter(isProactiveEventType);
    return {
      includeTimeAndActivity: false,
      offered: offered.length > 0 ? offered : [...PROACTIVE_EVENTS],
      internal: [],
      includeMcpEvents: false
    };
  }
  const offered = catalog.filter((event) => AUTOMATION_EVENTS[event].audience === "user");
  return {
    includeTimeAndActivity: true,
    offered,
    internal: catalog.filter((event) => AUTOMATION_EVENTS[event].audience === "internal"),
    includeMcpEvents: offered.includes("mcp.event")
  };
}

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
    flat: offered.filter((event) => !grouped.has(event) && event !== "mcp.event")
  };
}
