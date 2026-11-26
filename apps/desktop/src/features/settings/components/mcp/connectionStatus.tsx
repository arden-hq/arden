import { SettingsRows } from "@/components/layout/SettingsRows";
import {
  MCP_NEEDS_SIGN_IN_WORD,
  MCP_SIGN_IN_ACTION,
  mcpServersState,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { useState, type JSX } from "react";
import { setMcpServerEnabled } from "@/api/mcp";
import { ChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { Section } from "@/components/layout/Layout";
import {
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsStatus
} from "@/features/settings/components/SettingsPage";
import { connectionFailure } from "@/features/settings/components/mcp/connectionFailure";
import { useMutationState } from "@/hooks/useMutationState";
import {
  CONNECTION_ACTION_LABEL,
  type ConnectionActionLabel
} from "@/features/settings/components/mcp/connectionStatusValues";
import { MCP_SERVERS_STATE } from "@/lib/protocolValues/mcp";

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
  if (label === CONNECTION_ACTION_LABEL.manage || label === CONNECTION_ACTION_LABEL.openSkill) {
    return (
      <Button
        size="sm"
        variant="secondary"
        trailingIcon={ChevronRight}
        disabled={disabled}
        onClick={onClick}
        aria-label={
          label === CONNECTION_ACTION_LABEL.manage
            ? `Manage ${title}`
            : `Open the Skill for ${title}`
        }
      >
        {label}
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant={label === MCP_SIGN_IN_ACTION ? "primary" : "secondary"}
      disabled={disabled}
      onClick={onClick}
      aria-label={`${label} ${title}`}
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
  if (state === MCP_SERVERS_STATE.absent) return <SettingsStatus word="Not connected" />;
  if (state === MCP_SERVERS_STATE.off) return <SettingsStatus word="Off" />;
  if (state === MCP_SERVERS_STATE.needsAuth)
    return <SettingsStatus word={MCP_NEEDS_SIGN_IN_WORD} tone="warn" />;
  if (state === MCP_SERVERS_STATE.failed)
    return (
      <SettingsStatus
        word="Couldn’t connect"
        tone="bad"
        title={connectionFailure(servers) ?? undefined}
      />
    );
  if (state === MCP_SERVERS_STATE.ready) return null;
  return <SettingsSkeleton width={80} />;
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
  const on = pending ?? servers.some((server) => server.enabled);
  return (
    <SettingsSettingRow
      title={`Use ${title}`}
      detail={error ?? undefined}
      control={
        <SwitchControl
          checked={on}
          disabled={busy || servers.length === 0}
          aria-label={`Use ${title}`}
          onChange={(next) => {
            setPending(next);
            void run(async () => {
              for (const server of servers) await setMcpServerEnabled(server.name, next);
              await onChanged();
            }).finally(() => setPending(null));
          }}
        />
      }
    />
  );
}
