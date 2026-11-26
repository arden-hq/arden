import { useState, type JSX } from "react";
import { useMcpServers } from "@/stores/server-lists";
import {
  Bot,
  Brain,
  Calendar,
  CalendarDays,
  CheckList,
  GitPullRequest,
  Hash,
  HelpCircle,
  Hourglass,
  Image,
  Mail,
  MessageCircle,
  Plus,
  Settings,
  TimeSchedule,
  Zap,
  type ArdenIcon
} from "@/components/icons";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  TRIGGER_STATE,
  type AutomationEventType,
  type AutomationOldCondition,
  type AutomationTriggerSpec
} from "@arden-hq/protocol/automations";
import { CloseButton } from "@/components/ui/CloseButton";
import {
  SetupRow,
  SetupRowContent,
  SetupLabel,
  SetupTriggerFrame
} from "@/components/layout/SetupRows";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import { ScheduleEditor } from "@/components/domain/ScheduleEditor";
import { useEventCatalog } from "@/hooks/useEventCatalog";
import { appEventChoices, appEventLabel, type AppEventChoice } from "@/domain/automation/appEvents";
import { triggerMenuGroups } from "@/domain/automation/triggerMenuGroups";
import {
  DEFAULT_SCHEDULE,
  SCHEDULE_KIND,
  triggerKind,
  triggerSpecFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { triggerRowValue } from "@/features/automations/lib/runSetup";
import {
  AUTOMATION_EVENT_DEFINITION_AUDIENCE,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_TRIGGER_TYPE
} from "@/lib/protocolValues/automations";

const NEW_TIME_TRIGGER: AutomationTriggerSpec = {
  type: AUTOMATION_TRIGGER_TYPE.time,
  schedule: { kind: TRIGGER_STATE.daily, at: "09:00", days: "daily" }
};

const EVENT_ICONS: Record<AutomationEventType, ArdenIcon> = {
  event_approaching: Calendar,
  event_ended: CalendarDays,
  "calendar.changed": CalendarDays,
  "wiki.changed": Brain,
  "chat.quiet": MessageCircle,
  "email.received": Mail,
  "github.received": GitPullRequest,
  "task.changed": CheckList,
  "automation.run_ended": Bot,
  "automation.system_run_ended": Settings,
  "capture.arrived": Image,
  "ask.waiting": HelpCircle,
  "space.proposal_review_requested": CheckList,
  "mcp.event": Zap
};

const GROUP_ICONS: Record<string, ArdenIcon> = {
  calendar: Calendar,
  inbox: Mail,
  work: CheckList
};

function kindIcon(row: Schedule): ArdenIcon {
  switch (row.kind) {
    case SCHEDULE_KIND.at:
    case SCHEDULE_KIND.every:
      return TimeSchedule;
    case SCHEDULE_KIND.idle:
      return Hourglass;
    case SCHEDULE_KIND.count:
      return Hash;
    case SCHEDULE_KIND.event:
      return EVENT_ICONS[row.event];
  }
}

function appEventTrigger(choice: AppEventChoice): AutomationTriggerSpec {
  return triggerSpecFromSchedule({
    ...DEFAULT_SCHEDULE,
    kind: SCHEDULE_KIND.event,
    event: AUTOMATION_EVENT_TYPE.mcpEvent,
    mcpEvent: { server: choice.server, event: choice.event.name, arguments: {} }
  });
}

function appEventTag(added: boolean, choice: AppEventChoice): string | undefined {
  if (added) return "Added";
  return choice.needsArguments ? "Set up in chat" : undefined;
}

function kindLabel(row: Schedule): string {
  switch (row.kind) {
    case SCHEDULE_KIND.at:
    case SCHEDULE_KIND.every:
      return "Schedule";
    case SCHEDULE_KIND.idle:
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.name;
    case SCHEDULE_KIND.count:
      return AUTOMATION_ACTIVITY_TRIGGERS.count.name;
    case SCHEDULE_KIND.event:
      return AUTOMATION_EVENTS[row.event].name;
  }
}

function eventTrigger(eventType: AutomationEventType): AutomationTriggerSpec {
  return triggerSpecFromSchedule({
    ...DEFAULT_SCHEDULE,
    kind: SCHEDULE_KIND.event,
    event: eventType,
    lead: eventType === AUTOMATION_EVENT_TYPE.eventApproaching ? "15" : ""
  });
}

export function AutomationTriggerRows({
  rows,
  openIndex,
  oldCondition,
  runOnlyIf,
  anchor,
  disabled,
  onToggle,
  onChange,
  onRemove,
  onAdd
}: {
  rows: readonly [Schedule, ...Schedule[]];
  openIndex: number | undefined;
  oldCondition: (row: Schedule) => AutomationOldCondition | undefined;
  runOnlyIf: boolean;
  anchor: number | undefined;
  disabled: boolean;
  onToggle: (index: number) => void;
  onChange: (index: number, next: Schedule) => void;
  onRemove: (index: number) => void;
  onAdd: (trigger: AutomationTriggerSpec) => void;
}): JSX.Element {
  const catalog = useEventCatalog();
  const servers = useMcpServers();
  const appEvents = appEventChoices(servers);
  const offered = catalog.filter(
    (entry) =>
      AUTOMATION_EVENTS[entry.event_type].audience === AUTOMATION_EVENT_DEFINITION_AUDIENCE.user
  );
  const internal = catalog.filter(
    (entry) =>
      AUTOMATION_EVENTS[entry.event_type].audience === AUTOMATION_EVENT_DEFINITION_AUDIENCE.internal
  );
  const [addAt, setAddAt] = useState<MenuAt | null>(null);
  const kinds = rows.map(triggerKind);
  const eventTypes = rows.flatMap((row) => (row.kind === SCHEDULE_KIND.event ? [row.event] : []));
  const appEventsAdded = rows.flatMap((row) =>
    row.kind === SCHEDULE_KIND.event && row.mcpEvent !== null
      ? [`${row.mcpEvent.server}/${row.mcpEvent.event}`]
      : []
  );
  const add = (trigger: AutomationTriggerSpec) => {
    onAdd(trigger);
  };
  const { groups, flat } = triggerMenuGroups(offered.map((entry) => entry.event_type));
  const offersAppEvents = offered.some(
    (entry) => entry.event_type === AUTOMATION_EVENT_TYPE.mcpEvent
  );
  const appServers = offersAppEvents ? [...new Set(appEvents.map((choice) => choice.server))] : [];
  const eventItem = (eventType: AutomationEventType): MenuAction => ({
    id: eventType,
    icon: EVENT_ICONS[eventType],
    label: AUTOMATION_EVENTS[eventType].label,
    tag: eventTypes.includes(eventType) ? "Added" : undefined,
    run: () => add(eventTrigger(eventType))
  });
  const appActions = (server: string): MenuAction[] =>
    appEvents
      .filter((choice) => choice.server === server)
      .map((choice) => ({
        id: `${choice.server}/${choice.event.name}`,
        icon: EVENT_ICONS["mcp.event"],
        label: appEventLabel(
          choice.event.name,
          appEvents.filter((c) => c.server === server).map((c) => c.event.name)
        ),
        tag: appEventTag(appEventsAdded.includes(`${choice.server}/${choice.event.name}`), choice),
        disabled: choice.needsArguments,
        run: () => add(appEventTrigger(choice))
      }));
  const entries: MenuEntry[] = [
    { id: "time", type: "heading", label: "Time" },
    {
      id: "schedule",
      icon: TimeSchedule,
      label: kinds.includes("time") ? "Another schedule" : "On a schedule",
      run: () => add(NEW_TIME_TRIGGER)
    },
    { id: "activity", type: "heading", label: "Activity" },
    {
      id: "idle",
      icon: Hourglass,
      label: AUTOMATION_ACTIVITY_TRIGGERS.idle.name,
      tag: kinds.includes("idle") ? "Added" : undefined,
      disabled: kinds.includes("idle"),
      run: () => add({ type: AUTOMATION_TRIGGER_TYPE.idle, idle_minutes: 10 })
    },
    {
      id: "count",
      icon: Hash,
      label: AUTOMATION_ACTIVITY_TRIGGERS.count.label,
      tag: kinds.includes("count") ? "Added" : undefined,
      disabled: kinds.includes("count"),
      run: () => add({ type: AUTOMATION_TRIGGER_TYPE.count, every_n: 10 })
    },
    ...(flat.length > 0 || groups.length > 0 || appServers.length > 0
      ? [{ id: "events", type: "heading" as const, label: "Events" }]
      : []),
    ...groups.map((group) => ({
      id: group.id,
      icon: GROUP_ICONS[group.id] ?? Zap,
      label: group.label,
      tag: String(group.events.length),
      children: group.events.map(eventItem)
    })),
    ...flat.map(eventItem),
    ...appServers.map((server) => ({
      id: `app:${server}`,
      icon: EVENT_ICONS["mcp.event"],
      label: server,
      tag: String(appEvents.filter((choice) => choice.server === server).length),
      children: appActions(server)
    })),
    ...(internal.length > 0
      ? [
          { id: "internal-sep", type: "separator" as const },
          {
            id: "internals",
            icon: Settings,
            label: "Arden internals",
            tag: String(internal.length),
            children: internal.map((entry) => eventItem(entry.event_type))
          }
        ]
      : [])
  ];

  return (
    <>
      {rows.map((row, index) => {
        const label = kindLabel(row);
        const old = oldCondition(row);
        const value = triggerRowValue(row, old);
        const open = index === openIndex;
        return (
          <SetupTriggerFrame
            key={index}
            open={open}
            head={
              <SetupRow
                as="button"
                role="trigger"
                aria-expanded={open}
                title={`${label}: ${value}`}
                disabled={disabled}
                onClick={() => onToggle(index)}
                end={
                  rows.length > 1
                    ? {
                        kind: "icon",
                        place: "over",
                        node: (
                          <CloseButton
                            glyph="sm"
                            iconOnly
                            className="automation-setup-trigger__remove"
                            data-reveal
                            aria-label={`Remove ${label}`}
                            title="Remove this trigger"
                            disabled={disabled}
                            onClick={() => onRemove(index)}
                          />
                        )
                      }
                    : undefined
                }
              >
                <SetupRowContent icon={kindIcon(row)} label={label} value={value} />
              </SetupRow>
            }
          >
            <ScheduleEditor
              schedule={row}
              anchor={kinds[index] === AUTOMATION_TRIGGER_TYPE.time ? anchor : undefined}
              runOnlyIf={runOnlyIf ? { old } : undefined}
              onChange={(next) => onChange(index, next)}
            />
          </SetupTriggerFrame>
        );
      })}
      <SetupRow
        as="button"
        role="add"
        aria-haspopup="menu"
        aria-expanded={addAt !== null}
        disabled={disabled}
        onClick={(event) => setAddAt(addAt === null ? menuUnder(event, "end") : null)}
      >
        <SetupLabel icon={Plus} label="Add trigger" />
      </SetupRow>
      <ContextMenu
        state={addAt}
        onClose={() => setAddAt(null)}
        ariaLabel="Add trigger"
        entries={entries}
        drill
      />
    </>
  );
}
