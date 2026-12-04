import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  SYSTEM_TRIGGER_SCOPE,
  TRIGGER_STATE,
  type AutomationEventType,
  type AutomationOldCondition,
  type AutomationTriggerSpec,
  type SystemTriggerScope
} from "@arden-hq/protocol/automations";
import { useState, type JSX } from "react";
import { ScheduleEditor } from "@/components/domain/ScheduleEditor";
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
  SetupLabel,
  SetupRow,
  SetupRowContent,
  SetupTriggerFrame
} from "@/components/layout/SetupRows";
import { CloseButton } from "@/components/ui/CloseButton";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { appEventChoices, appEventLabel } from "@/domain/automation/appEvents";
import { triggerChoicesForScope, triggerMenuGroups } from "@/domain/automation/triggerMenuGroups";
import {
  DEFAULT_SCHEDULE,
  triggerKind,
  triggerSpecFromSchedule,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { triggerRowValue } from "@/features/automations/lib/schedule";
import { useEventCatalog } from "@/hooks/useEventCatalog";
import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import { useMcpServers } from "@/stores/server-lists";

const NEW_TIME_TRIGGER: AutomationTriggerSpec = {
  type: "time",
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
  "mcp.event": Zap
};

const GROUP_ICONS: Record<string, ArdenIcon> = {
  calendar: Calendar,
  inbox: Mail,
  work: CheckList
};

const kindIcon = (row: Schedule): ArdenIcon => {
  if (row.kind === "at" || row.kind === "every") return TimeSchedule;
  if (row.kind === "idle") return Hourglass;
  if (row.kind === "count") return Hash;
  return EVENT_ICONS[row.event];
};

const kindLabel = (row: Schedule): string => {
  if (row.kind === "at" || row.kind === "every") return "Schedule";
  if (row.kind === "idle") return AUTOMATION_ACTIVITY_TRIGGERS.idle.name;
  if (row.kind === "count") return AUTOMATION_ACTIVITY_TRIGGERS.count.name;
  return AUTOMATION_EVENTS[row.event].name;
};

export function AutomationTriggerRows({
  rows,
  openIndex,
  oldCondition,
  runOnlyIf,
  triggerScope = SYSTEM_TRIGGER_SCOPE.any,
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
  triggerScope?: SystemTriggerScope;
  anchor: number | undefined;
  disabled: boolean;
  onToggle: (index: number) => void;
  onChange: (index: number, next: Schedule) => void;
  onRemove: (index: number) => void;
  onAdd: (trigger: AutomationTriggerSpec) => void;
}): JSX.Element {
  const catalog = useEventCatalog();
  const appEvents = appEventChoices(useMcpServers());
  const scopeChoices = triggerChoicesForScope(
    catalog.map((e) => e.event_type),
    triggerScope
  );
  const [addAt, setAddAt] = useState<MenuAt | null>(null);
  const kinds = rows.map(triggerKind);
  const eventTypes = rows.flatMap((r) => (r.kind === "event" ? [r.event] : []));
  const appEventsAdded = rows.flatMap((r) =>
    r.kind === "event" && r.mcpEvent ? [`${r.mcpEvent.server}/${r.mcpEvent.event}`] : []
  );
  const { groups, flat } = triggerMenuGroups(scopeChoices.offered);
  const appServers = scopeChoices.includeMcpEvents
    ? [...new Set(appEvents.map((c) => c.server))]
    : [];

  const eventItem = (eventType: AutomationEventType): MenuAction => ({
    id: eventType,
    icon: EVENT_ICONS[eventType],
    label: AUTOMATION_EVENTS[eventType].label,
    tag: eventTypes.includes(eventType) ? "Added" : undefined,
    run: () =>
      onAdd(
        triggerSpecFromSchedule({
          ...DEFAULT_SCHEDULE,
          kind: "event",
          event: eventType,
          lead: eventType === "event_approaching" ? "15" : ""
        })
      )
  });

  const entries: MenuEntry[] = scopeChoices.includeTimeAndActivity
    ? [
        { id: "time", type: "heading", label: "Time" },
        {
          id: "schedule",
          icon: TimeSchedule,
          label: kinds.includes("time") ? "Another schedule" : "On a schedule",
          run: () => onAdd(NEW_TIME_TRIGGER)
        },
        { id: "activity", type: "heading", label: "Activity" },
        {
          id: "idle",
          icon: Hourglass,
          label: AUTOMATION_ACTIVITY_TRIGGERS.idle.name,
          tag: kinds.includes("idle") ? "Added" : undefined,
          disabled: kinds.includes("idle"),
          run: () => onAdd({ type: "idle", idle_minutes: 10 })
        },
        {
          id: "count",
          icon: Hash,
          label: AUTOMATION_ACTIVITY_TRIGGERS.count.label,
          tag: kinds.includes("count") ? "Added" : undefined,
          disabled: kinds.includes("count"),
          run: () => onAdd({ type: "count", every_n: 10 })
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
        ...appServers.map((server) => {
          const choices = appEvents.filter((c) => c.server === server);
          const names = choices.map((c) => c.event.name);
          return {
            id: `app:${server}`,
            icon: EVENT_ICONS["mcp.event"],
            label: server,
            tag: String(choices.length),
            children: choices.map((choice) => {
              const id = `${choice.server}/${choice.event.name}`;
              let tag: string | undefined;
              if (appEventsAdded.includes(id)) tag = "Added";
              else if (choice.needsArguments) tag = "Set up in chat";
              return {
                id,
                icon: EVENT_ICONS["mcp.event"],
                label: appEventLabel(choice.event.name, names),
                tag,
                disabled: choice.needsArguments,
                run: () =>
                  onAdd(
                    triggerSpecFromSchedule({
                      ...DEFAULT_SCHEDULE,
                      kind: "event",
                      event: "mcp.event",
                      mcpEvent: { server: choice.server, event: choice.event.name, arguments: {} }
                    })
                  )
              };
            })
          };
        }),
        ...(scopeChoices.internal.length > 0
          ? [
              { id: "internal-sep", type: "separator" as const },
              {
                id: "internals",
                icon: Settings,
                label: "Arden internals",
                tag: String(scopeChoices.internal.length),
                children: scopeChoices.internal.map(eventItem)
              }
            ]
          : [])
      ]
    : scopeChoices.offered.map(eventItem);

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
              anchor={kinds[index] === "time" ? anchor : undefined}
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
