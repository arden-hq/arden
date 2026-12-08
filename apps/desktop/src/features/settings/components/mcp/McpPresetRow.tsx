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
import type { BrandSlug } from "@/components/brand/logos";
import {
  ConnectionActions,
  ConnectionStatus
} from "@/features/settings/components/mcp/connectionStatus";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import {
  connectedGitHub,
  connectionFailure,
  connectionSummary,
  reconnectEnabledServers,
  serverAccountIdentity,
  startPresetOAuth,
  type ConnectionActionLabel
} from "@/actions/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";

const PRESET_BRANDS: Record<McpPresetId, BrandSlug> = {
  cloudflare: "cloudflare",
  github: "github",
  gitlab: "gitlab",
  granola: "granola",
  linear: "linear",
  notion: "notion",
  posthog: "posthog",
  sentry: "sentry",
  slack: "slack",
  stripe: "stripe",
  supabase: "supabase",
  vercel: "vercel"
};

export function McpPresetRow({
  preset,
  servers,
  eventsSummary,
  onChanged,
  onManage
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  eventsSummary: string | undefined;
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
  const needsSetupPage =
    servers.length === 0 &&
    preset.auth.type === "oauth" &&
    preset.auth.clientType === "confidential";
  let action: { label: ConnectionActionLabel; run: () => void } | undefined;
  if (servers.length === 0) action = { label: "Connect", run: needsSetupPage ? onManage : connect };
  else if (state === "needs_auth") action = { label: MCP_SIGN_IN_ACTION, run: connect };
  else if (state === "failed")
    action = {
      label: "Retry",
      run: () => void run(() => reconnectEnabledServers(servers, onChanged))
    };

  const rowAction =
    action === undefined
      ? { onOpen: onManage }
      : {
          end: (
            <ConnectionActions
              title={preset.title}
              action={action}
              disabled={busy}
              onManage={servers.length > 0 ? onManage : undefined}
            />
          )
        };

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug={PRESET_BRANDS[preset.id]} label={preset.title} size={ICON.XL} />}
      title={preset.title}
      sub={error ?? connectionSummary(servers, preset.description)}
      cell={<ConnectionStatus servers={servers} eventsSummary={eventsSummary} />}
      {...rowAction}
    />
  );
}

export function GitHubRow({
  preset,
  servers,
  github,
  eventsSummary,
  onChanged,
  onManage
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  github: GitHubConnectionState | undefined;
  eventsSummary: string | undefined;
  onChanged: () => Promise<void>;
  onManage: () => void;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const connection = connectedGitHub(github);
  const connected = connection !== undefined && servers.length > 0;
  const login = servers.flatMap((server) => serverAccountIdentity(server) ?? [])[0];
  const method = connection?.source === GITHUB_CONNECTION_SOURCE.app ? "GitHub App" : "token";
  const line = [login, method, connection?.readOnly === false ? undefined : "Read-only"]
    .filter((part) => part !== undefined)
    .join(", ");
  const failure = connected ? connectionFailure(servers) : null;
  let action: { label: ConnectionActionLabel; run: () => void } | undefined;
  if (failure !== null)
    action = {
      label: "Retry",
      run: () => void run(() => reconnectEnabledServers(servers, onChanged))
    };
  else if (!connected)
    action = {
      label: "Connect",
      run: onManage
    };

  const rowAction =
    action === undefined
      ? { onOpen: onManage }
      : {
          end: (
            <ConnectionActions
              title={preset.title}
              disabled={busy}
              action={action}
              onManage={connected ? onManage : undefined}
            />
          )
        };

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug="github" label={preset.title} size={ICON.XL} />}
      title={preset.title}
      sub={error ?? (connected ? connectionSummary(servers, line) : preset.description)}
      cell={
        connected ? <ConnectionStatus servers={servers} eventsSummary={eventsSummary} /> : undefined
      }
      {...rowAction}
    />
  );
}
