import { APP_EVENT, TRIGGER_TYPE, type Automation } from "@arden-hq/protocol/automations";
import {
  MCP_NEEDS_SIGN_IN_WORD,
  MCP_SIGN_IN_ACTION,
  mcpServersState,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { countOf } from "@arden-hq/std/count";
import { useState, type JSX } from "react";
import { navigateToAutomations } from "@/actions/navigation";
import { setMcpServerEnabled } from "@/api/mcp";
import { ChevronRight } from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { ClampedText } from "@/components/ui/ClampedText";
import { appEventLabel } from "@/domain/automation/appEvents";
import {
  SettingsDataRow,
  SettingsLink,
  SettingsSkeleton,
  SettingsStatus,
  SettingsSwitchRow,
  SettingsTableHead
} from "@/features/settings/components/SettingsPage";
import {
  CONNECTION_ACTION_LABEL,
  connectionFailure,
  type ConnectionActionLabel
} from "@/features/settings/lib/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { useAutomations, useMcpServers } from "@/stores/server-lists";

export function ConnectionAction({
  label,
  title,
  disabled,
  onClick
}: {
  label: ConnectionActionLabel;
  title: string;
  disabled: boolean;
  onClick: () => void;
}): JSX.Element {
  const isNav =
    label === CONNECTION_ACTION_LABEL.manage || label === CONNECTION_ACTION_LABEL.openSkill;
  return (
    <Button
      size="sm"
      variant={!isNav && label === MCP_SIGN_IN_ACTION ? "primary" : "secondary"}
      trailingIcon={isNav ? ChevronRight : undefined}
      disabled={disabled}
      onClick={onClick}
      aria-label={
        label === CONNECTION_ACTION_LABEL.openSkill
          ? `Open the Skill for ${title}`
          : `${label} ${title}`
      }
    >
      {label}
    </Button>
  );
}

export function ConnectionStatus({
  servers
}: {
  servers: ReadonlyArray<McpServer>;
}): JSX.Element | null {
  const state = mcpServersState(servers);
  if (state === "absent") return <SettingsStatus word="Not connected" />;
  if (state === "off") return <SettingsStatus word="Off" />;
  if (state === "needs_auth") return <SettingsStatus word={MCP_NEEDS_SIGN_IN_WORD} tone="warn" />;
  if (state === "failed")
    return (
      <SettingsStatus
        word="Couldn’t connect"
        tone="bad"
        title={connectionFailure(servers) ?? undefined}
      />
    );
  if (state === "ready") return null;
  return <SettingsSkeleton width={80} />;
}

export function ConnectionEnabledRow({
  title,
  servers,
  onChanged
}: {
  title: string;
  servers: ReadonlyArray<McpServer>;
  onChanged: () => Promise<void>;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const [pending, setPending] = useState<boolean | null>(null);
  return (
    <SettingsSwitchRow
      title={`Use ${title}`}
      detail={error ?? undefined}
      checked={pending ?? servers.some((server) => server.enabled)}
      disabled={busy || servers.length === 0}
      onChange={(next) => {
        setPending(next);
        void run(async () => {
          for (const server of servers) await setMcpServerEnabled(server.name, next);
          await onChanged();
        }).finally(() => setPending(null));
      }}
    />
  );
}

export function ConnectionSwitch({
  title,
  servers,
  onChanged
}: {
  title: string;
  servers: ReadonlyArray<McpServer>;
  onChanged: () => Promise<void>;
}): JSX.Element {
  return (
    <Section label="Connection">
      <SettingsRows>
        <ConnectionEnabledRow title={title} servers={servers} onChanged={onChanged} />
      </SettingsRows>
    </Section>
  );
}

const listeners = (
  automations: ReadonlyArray<Automation>,
  server: string,
  event: string
): ReadonlyArray<Automation> =>
  automations.filter((automation) =>
    automation.triggers.some(
      (trigger) =>
        trigger.type === TRIGGER_TYPE.event &&
        trigger.event_type === APP_EVENT &&
        trigger.mcp_event.server === server &&
        trigger.mcp_event.event === event
    )
  );

export function EventsSection({ server }: { server: string }): JSX.Element | null {
  const servers = useMcpServers();
  const automations = useAutomations() ?? [];
  const events = servers?.find((candidate) => candidate.name === server)?.events ?? [];
  if (events.length === 0) return null;
  const siblings = events.map((listed) => listed.name);

  return (
    <Section label="Events" meta={countOf(events.length, "event")}>
      <SettingsRows>
        <SettingsTableHead columns="skill" labels={["Event", "Automations"]} />
        {events.map((event) => {
          const matched = listeners(automations, server, event.name);
          return (
            <SettingsDataRow
              key={event.name}
              columns="skill"
              wrap
              title={appEventLabel(event.name, siblings)}
              sub={
                event.description ? (
                  <ClampedText lines={2}>{event.description}</ClampedText>
                ) : undefined
              }
              end={
                matched.length === 0 ? undefined : (
                  <Stack row nowrap gap="md">
                    {matched.map((automation) => (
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
        })}
      </SettingsRows>
    </Section>
  );
}
