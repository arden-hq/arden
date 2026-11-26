import { SettingsLink } from "@/features/settings/components/SettingsPage";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { appEventLabel } from "@/domain/automation/appEvents";
import { type JSX } from "react";
import type { Automation } from "@arden-hq/protocol/automations";
import type { McpEvent } from "@arden-hq/protocol/mcp";
import { navigateToAutomations } from "@/actions/navigation";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsDataRow, SettingsTableHead } from "@/features/settings/components/SettingsPage";
import { ToolDescription } from "@/features/settings/components/ToolDescription";
import { useAutomations, useMcpServers } from "@/stores/server-lists";
import { AUTOMATION_TRIGGER_TYPE } from "@/lib/protocolValues/automations";

const formatEventCount = (count: number): string => `${count} ${count === 1 ? "event" : "events"}`;

const listeners = (
  automations: ReadonlyArray<Automation>,
  server: string,
  event: string
): ReadonlyArray<Automation> =>
  automations.filter((automation) =>
    automation.triggers.some(
      (trigger) =>
        trigger.type === AUTOMATION_TRIGGER_TYPE.event &&
        trigger.mcp_event?.server === server &&
        trigger.mcp_event.event === event
    )
  );

function EventRow({
  event,
  siblings,
  automations
}: {
  event: McpEvent;
  siblings: readonly string[];
  automations: ReadonlyArray<Automation>;
}): JSX.Element {
  return (
    <SettingsDataRow
      columns="skill"
      wrap
      title={appEventLabel(event.name, siblings)}
      sub={event.description ? <ToolDescription text={event.description} /> : undefined}
      end={
        automations.length === 0 ? undefined : (
          <Stack row nowrap gap="md">
            {automations.map((automation) => (
              <SettingsLink
                key={automation.task_id}
                onClick={() => void navigateToAutomations(automation.task_id)}
              >
                {automation.name}
              </SettingsLink>
            ))}
          </Stack>
        )
      }
    />
  );
}

export function EventsSection({ server }: { server: string }): JSX.Element | null {
  const servers = useMcpServers();
  const automations = useAutomations() ?? [];
  const events = servers?.find((candidate) => candidate.name === server)?.events ?? [];
  if (events.length === 0) return null;
  return (
    <Section label="Events" meta={formatEventCount(events.length)}>
      <SettingsRows>
        <SettingsTableHead columns="skill" labels={["Event", "Automations"]} />
        {events.map((event) => (
          <EventRow
            key={event.name}
            event={event}
            siblings={events.map((listed) => listed.name)}
            automations={listeners(automations, server, event.name)}
          />
        ))}
      </SettingsRows>
    </Section>
  );
}
