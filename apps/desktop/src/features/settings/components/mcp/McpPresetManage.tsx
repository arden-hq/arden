import { SettingsRows } from "@/components/layout/SettingsRows";
import { mcpServerNeedsSignIn, type McpPreset, type McpServer } from "@arden-hq/protocol/mcp";
import type { JSX, ReactNode } from "react";
import { McpClientSetup } from "./McpClientSetup";
import { installMcpPreset, reconnectMcpServer, removeMcpServer, startMcpOAuth } from "@/api/mcp";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import {
  ConnectionStatus,
  ConnectionEnabledRow
} from "@/features/settings/components/mcp/connectionStatus";
import { connectionFailure } from "./connectionFailure";
import { ToolsSection } from "@/features/settings/components/mcp/ToolsSection";
import { EventsSection } from "@/features/settings/components/mcp/EventsSection";
import { mcpToolSource } from "@/features/settings/components/mcp/toolSource";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsError,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import { MCP_CONNECTION_STATUS, MCP_PRESET_ID } from "@/lib/protocolValues/mcp";

export function McpPresetManage({
  preset,
  servers,
  onClose,
  onChanged,
  onDisconnected
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onDisconnected: () => Promise<void>;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const server = servers[0];

  function reauthorize(): void {
    void run(async () => {
      const target = server ?? (await installMcpPreset(preset.id)).servers[0];
      if (target === undefined) throw new Error("The connection couldn’t be installed.");
      const result = await startMcpOAuth(target.name);
      await onChanged();
      if (result.authorizationUrl === null) return;
      await openAuthorization(result.authorizationUrl);
    });
  }

  function disconnect(): void {
    void run(async () => {
      for (const candidate of servers) await removeMcpServer(candidate.name);
      await onDisconnected();
    });
  }

  const account = (signIn: ReactNode): JSX.Element => (
    <Section label={preset.id === MCP_PRESET_ID.slack ? "Workspace" : "Account"}>
      {error !== null && <SettingsError title="Couldn’t update connection" message={error} />}
      <SettingsRows>
        <SettingsDataRow
          columns="account"
          title={server?.accountIdentity ?? `${preset.title} account`}
          sub={
            connectionFailure(servers) ??
            (server === undefined ? "Sign in to connect on this Mac." : preset.title)
          }
          cell={<ConnectionStatus servers={servers} />}
          end={
            <>
              {(server === undefined || servers.some(mcpServerNeedsSignIn)) && signIn}
              {servers.some(
                (candidate) =>
                  candidate.enabled && candidate.status === MCP_CONNECTION_STATUS.failed
              ) && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      for (const candidate of servers.filter((item) => item.enabled))
                        await reconnectMcpServer(candidate.name);
                      await onChanged();
                    })
                  }
                >
                  Retry
                </Button>
              )}
              {server !== undefined && (
                <ConfirmAction
                  label={`Disconnect ${preset.title}`}
                  description={`${preset.title} tools stop working. You can connect it again later.`}
                  confirmLabel="Disconnect"
                  busy={busy}
                  onConfirm={disconnect}
                >
                  Disconnect
                </ConfirmAction>
              )}
            </>
          }
        />
        {server !== undefined && (
          <ConnectionEnabledRow title={preset.title} servers={servers} onChanged={onChanged} />
        )}
      </SettingsRows>
    </Section>
  );

  return (
    <div className="settings-subview">
      <SettingsSubPage title={preset.title} backLabel="Connections" onBack={onClose} />
      {preset.id === MCP_PRESET_ID.slack ? (
        <McpClientSetup preset={preset} hasAccount={server !== undefined} onChanged={onChanged}>
          {account}
        </McpClientSetup>
      ) : (
        account(
          <Button size="sm" disabled={busy} onClick={reauthorize}>
            Sign in
          </Button>
        )
      )}
      {server !== undefined && (
        <ToolsSection sources={servers.map((candidate) => mcpToolSource(candidate.name))} />
      )}
      {server !== undefined && <EventsSection server={server.name} />}
    </div>
  );
}
