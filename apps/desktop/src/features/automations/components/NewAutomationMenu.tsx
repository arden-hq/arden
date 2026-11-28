import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  TRIGGER_STATE
} from "@arden-hq/protocol/automations";
import type { RefObject } from "react";
import { Stack } from "@/components/layout/Layout";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { MenuHeading, MenuItem } from "@/components/ui/MenuItem";
import { TEMPLATES, type AutomationPreset } from "@/features/automations/lib/templates";

function cadenceForPayload(payload: AutomationPreset): string | undefined {
  const [trigger] = payload.triggers;
  if (!trigger) return undefined;
  switch (trigger.type) {
    case "time":
      if (trigger.schedule.kind === TRIGGER_STATE.interval)
        return `every ${trigger.schedule.every}`;
      return trigger.schedule.kind === TRIGGER_STATE.daily ? trigger.schedule.days : "once";
    case "event":
      return AUTOMATION_EVENTS[trigger.event_type].name;
    case "idle":
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(trigger.idle_minutes);
    case "count":
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(trigger.every_n);
  }
}

export function NewAutomationMenu({
  open,
  onClose,
  anchor,
  onPick
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  onPick: (preset: AutomationPreset | null) => void;
}): React.JSX.Element {
  const pick = (preset: AutomationPreset | null) => {
    onPick(preset);
    onClose();
  };
  const items = [
    ...TEMPLATES.map((t) => ({
      key: t.id,
      title: t.name,
      description: t.blurb,
      cadence: cadenceForPayload(t.payload),
      preset: t.payload as AutomationPreset | null
    })),
    {
      key: "scratch",
      title: "Start from scratch",
      description: undefined,
      cadence: undefined,
      preset: null
    }
  ];
  return (
    <AnchoredPopover
      open={open}
      onClose={onClose}
      anchor={anchor}
      variant="menu"
      ariaLabel="Create automation"
      menuSize="broad"
    >
      <MenuHeading>Templates</MenuHeading>
      {items.map((item) => (
        <MenuItem
          key={item.key}
          rich
          tall
          trailing={
            item.cadence ? (
              <Stack row nowrap push>
                <em className="shrink-0 whitespace-nowrap text-fixed-metadata font-medium leading-[var(--leading-metadata)] not-italic text-muted tabular-nums">
                  {item.cadence}
                </em>
              </Stack>
            ) : null
          }
          onClick={() => pick(item.preset)}
        >
          <span className="grid min-w-0 gap-0.5">
            <b className="block text-fixed-metadata font-medium leading-[var(--leading-label)]">
              {item.title}
            </b>
            {item.description && (
              <small className="block text-fixed-metadata leading-[var(--leading-metadata)] text-muted">
                {item.description}
              </small>
            )}
          </span>
        </MenuItem>
      ))}
    </AnchoredPopover>
  );
}
