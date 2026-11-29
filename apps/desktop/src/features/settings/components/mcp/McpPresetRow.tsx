import {
  GITHUB_CONNECTION_SOURCE,
  MCP_SIGN_IN_ACTION,
  mcpServersState,
  type GitHubConnectionState,
  type McpPreset,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import type { JSX } from "react";
import { BrandMark } from "@/components/brand/BrandMark";
import {
  ConnectionAction,
  ConnectionStatus
} from "@/features/settings/components/mcp/connectionStatus";
import { SettingsDataRow, SettingsStatus } from "@/features/settings/components/SettingsPage";
import {
  CONNECTION_ACTION_LABEL,
  connectedGitHub,
  connectionFailure,
  connectionSummary,
  reconnectEnabledServers,
  serverAccountIdentity,
  startPresetOAuth,
  type ConnectionActionLabel
} from "@/features/settings/lib/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";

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
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const connect = () =>
    void run(() =>
      startPresetOAuth(
        preset.id,
        servers,
        `${preset.title} did not install any services.`,
        onChanged
      )
    );
  const state = mcpServersState(servers);
  let action: { label: ConnectionActionLabel; run: () => void } = {
    label: "Manage",
    run: onManage
  };
  if (servers.length === 0) action = { label: "Connect", run: connect };
  else if (state === "needs_auth") action = { label: MCP_SIGN_IN_ACTION, run: connect };
  else if (state === "failed")
    action = {
      label: "Retry",
      run: () => void run(() => reconnectEnabledServers(servers, onChanged))
    };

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
          {preset.id === "slack" && action.label !== CONNECTION_ACTION_LABEL.manage && (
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

export function GitHubRow({
  preset,
  servers,
  github,
  onChanged,
  onManage
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  github: GitHubConnectionState | undefined;
  onChanged: () => Promise<void>;
  onManage: () => void;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const connection = connectedGitHub(github);
  const connected = connection !== undefined && servers.length > 0;
  const failure = connected ? connectionFailure(servers) : null;
  const login = servers.flatMap((server) => serverAccountIdentity(server) ?? [])[0];
  const method = connection?.source === GITHUB_CONNECTION_SOURCE.app ? "GitHub App" : "token";
  const line = [login, method, connection?.readOnly === false ? undefined : "Read-only"]
    .filter((part) => part !== undefined)
    .join(", ");

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug="github" label={preset.title} size={ICON.XL} />}
      title={preset.title}
      sub={error ?? (connected ? connectionSummary(servers, line) : preset.description)}
      cell={
        connected ? <ConnectionStatus servers={servers} /> : <SettingsStatus word="Not connected" />
      }
      end={
        <>
          {failure !== null && (
            <ConnectionAction
              label="Retry"
              title={preset.title}
              disabled={busy}
              onClick={() => void run(() => reconnectEnabledServers(servers, onChanged))}
            />
          )}
          <ConnectionAction
            label={connected ? "Manage" : "Connect"}
            title={preset.title}
            disabled={busy}
            onClick={
              connected
                ? onManage
                : () =>
                    void run(() =>
                      startPresetOAuth(
                        preset.id,
                        [],
                        "GitHub didn’t install. Try connecting again.",
                        onChanged
                      )
                    )
            }
          />
          {!connected && (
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
