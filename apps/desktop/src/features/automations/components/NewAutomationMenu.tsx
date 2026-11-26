import type { RefObject } from "react";
import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENTS,
  TRIGGER_STATE
} from "@arden-hq/protocol/automations";
import { Stack } from "@/components/layout/Layout";
import { TEMPLATES, type AutomationPreset } from "@/features/automations/lib/templates";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { MenuHeading, MenuItem } from "@/components/ui/MenuItem";
import { AUTOMATION_TRIGGER_TYPE } from "@/lib/protocolValues/automations";

function cadenceForPayload(payload: AutomationPreset): string | undefined {
  const [trigger] = payload.triggers;
  if (trigger === undefined) return undefined;
  switch (trigger.type) {
    case AUTOMATION_TRIGGER_TYPE.time:
      switch (trigger.schedule.kind) {
        case TRIGGER_STATE.interval:
          return `every ${trigger.schedule.every}`;
        case TRIGGER_STATE.daily:
          return trigger.schedule.days;
        case TRIGGER_STATE.next:
        case TRIGGER_STATE.once:
          return "once";
      }
    case AUTOMATION_TRIGGER_TYPE.event:
      return AUTOMATION_EVENTS[trigger.event_type].name;
    case AUTOMATION_TRIGGER_TYPE.idle:
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(trigger.idle_minutes);
    case AUTOMATION_TRIGGER_TYPE.count:
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(trigger.every_n);
  }
}

function RichRow({
  title,
  description,
  cadence,
  onClick
}: {
  title: string;
  description?: string | undefined;
  cadence?: string | undefined;
  onClick: () => void;
}) {
  return (
    <MenuItem
      rich
      tall
      trailing={
        cadence ? (
          <Stack row nowrap push>
            <em className="shrink-0 whitespace-nowrap text-2xs font-medium leading-[var(--leading-metadata)] not-italic text-muted tabular-nums">
              {cadence}
            </em>
          </Stack>
        ) : null
      }
      onClick={onClick}
    >
      <span className="grid min-w-0 gap-0.5">
        <b className="block text-xs font-medium leading-[var(--leading-label)]">{title}</b>
        {description && (
          <small className="block text-2xs leading-[var(--leading-metadata)] text-muted">
            {description}
          </small>
        )}
      </span>
    </MenuItem>
  );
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
      {TEMPLATES.map((t) => (
        <RichRow
          key={t.id}
          title={t.name}
          description={t.blurb}
          cadence={cadenceForPayload(t.payload)}
          onClick={() => pick(t.payload)}
        />
      ))}
      <RichRow title="Start from scratch" onClick={() => pick(null)} />
    </AnchoredPopover>
  );
}
