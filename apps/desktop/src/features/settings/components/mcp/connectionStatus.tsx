import { APP_EVENT, TRIGGER_TYPE, type Automation } from "@arden-hq/protocol/automations";
import { MCP_NEEDS_SIGN_IN_WORD, mcpServersState, type McpServer } from "@arden-hq/protocol/mcp";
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
  SettingsRowAction,
  SettingsSkeleton,
  SettingsStatus,
  SettingsSwitchRow,
  SettingsTableHead
} from "@/features/settings/components/SettingsPage";
import { connectionFailure, type ConnectionActionLabel } from "@/actions/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";
import { useAutomations, useMcpServers } from "@/stores/server-lists";

export function ConnectionActions({
  title,
  action,
  disabled,
  onManage
}: {
  title: string;
  action?: { label: ConnectionActionLabel; run: () => void } | undefined;
  disabled: boolean;
  onManage?: (() => void) | undefined;
}): JSX.Element {
  return (
    <span className="grid grid-cols-[var(--row-action-width)_var(--control-size-sm)] items-center justify-items-end gap-[var(--space-1-5)]">
      <span>
        {action !== undefined && (
          <SettingsRowAction
            disabled={disabled}
            onClick={action.run}
            aria-label={`${action.label} ${title}`}
          >
            {action.label}
          </SettingsRowAction>
        )}
      </span>
      <span>
        {onManage !== undefined && (
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={onManage}
            aria-label={`Manage ${title}`}
          >
            <ChevronRight size={ICON.SM} />
          </Button>
        )}
      </span>
    </span>
  );
}

export function ConnectionStatus({
  servers,
  hideAbsent = false
}: {
  servers: ReadonlyArray<McpServer>;
  hideAbsent?: boolean;
}): JSX.Element | null {
  const state = mcpServersState(servers);
  if (state === "absent") return hideAbsent ? null : <SettingsStatus word="Not connected" />;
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
