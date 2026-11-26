import { ICON } from "@/lib/theme/icons";
import {
  MCP_SIGN_IN_ACTION,
  mcpServersState,
  type McpPreset,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { installMcpPreset, reconnectMcpServer, startMcpOAuth } from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import {
  ConnectionAction,
  ConnectionStatus
} from "@/features/settings/components/mcp/connectionStatus";
import { connectionSummary } from "@/features/settings/components/mcp/connectionFailure";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import { MCP_PRESET_ID, MCP_SERVERS_STATE } from "@/lib/protocolValues/mcp";
import {
  CONNECTION_ACTION_LABEL,
  type ConnectionActionLabel
} from "@/features/settings/components/mcp/connectionStatusValues";

const PRESET_BRANDS: Record<McpPresetId, string> = {
  github: "github",
  linear: "linear",
  notion: "notion",
  slack: "slack",
  vercel: "vercel"
};

export function McpPresetRow({
  preset,
  servers,
  onChanged,
  onManage
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  onChanged: () => Promise<void>;
  onManage: () => void;
}): React.JSX.Element {
  const { busy, error, run } = useMutationState();
  const installed = servers.length > 0;
  const enabled = servers.filter((server) => server.enabled);

  async function authorize(targets: ReadonlyArray<McpServer>): Promise<void> {
    const server = targets.find((candidate) => candidate.enabled) ?? targets[0];
    if (!server) throw new Error(`${preset.title} did not install any services.`);
    const result = await startMcpOAuth(server.name);
    await onChanged();
    if (result.authorizationUrl === null) return;
    await openAuthorization(result.authorizationUrl);
  }

  function reconnect(): void {
    void run(async () => {
      for (const server of enabled) await reconnectMcpServer(server.name);
      await onChanged();
    });
  }

  function connect(): void {
    void run(async () => {
      const targets = installed ? servers : (await installMcpPreset(preset.id)).servers;
      await authorize(targets);
    });
  }

  const action = presetAction();

  function presetAction(): { label: ConnectionActionLabel; run: () => void } {
    if (!installed) return { label: "Connect", run: connect };
    const state = mcpServersState(servers);
    if (state === MCP_SERVERS_STATE.needsAuth)
      return { label: MCP_SIGN_IN_ACTION, run: () => void run(() => authorize(servers)) };
    if (state === MCP_SERVERS_STATE.failed) return { label: "Retry", run: reconnect };
    return { label: "Manage", run: onManage };
  }

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug={PRESET_BRANDS[preset.id]} label={preset.title} size={ICON.XL} />}
      title={preset.title}
      sub={error ?? connectionSummary(servers, preset.description)}
      cell={<ConnectionStatus servers={servers} />}
      end={
        <>
          <ConnectionAction
            label={action.label}
            title={preset.title}
            disabled={busy}
            onClick={action.run}
          />
          {preset.id === MCP_PRESET_ID.slack && action.label !== CONNECTION_ACTION_LABEL.manage && (
            <ConnectionAction
              label="Manage"
              title={preset.title}
              disabled={busy}
              onClick={onManage}
            />
          )}
        </>
      }
    />
  );
}
