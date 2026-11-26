import type { ConnectionActionLabel } from "@/features/settings/components/mcp/connectionStatusValues";
import { ICON } from "@/lib/theme/icons";
import { MCP_SIGN_IN_ACTION, mcpServerNeedsSignIn, type McpServer } from "@arden-hq/protocol/mcp";

import { reconnectMcpServer, startMcpOAuth } from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import { resolveBrandSlug } from "@/components/brand/resolveBrandSlug";
import {
  ConnectionAction,
  ConnectionStatus
} from "@/features/settings/components/mcp/connectionStatus";
import { connectionSummary } from "@/features/settings/components/mcp/connectionFailure";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import { MCP_CONNECTION_STATUS, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";
import { MCP_AUTH_MODE } from "@/lib/protocolValues/mcp";

function serverPlace(server: McpServer): string {
  if (server.transport.type === MCP_TRANSPORT_TYPE.stdio) return server.transport.command;
  try {
    return new URL(server.transport.url).host;
  } catch {
    return server.transport.url;
  }
}

export function McpServerRow({
  server,
  onManage,
  onChanged
}: {
  server: McpServer;
  onManage: () => void;
  onChanged: () => Promise<void>;
}): React.JSX.Element {
  const { busy, error, run } = useMutationState();
  const oauth =
    server.transport.type === MCP_TRANSPORT_TYPE.http &&
    server.transport.auth === MCP_AUTH_MODE.oauth;
  const toolLabel = `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`;

  function authenticate(): void {
    void run(async () => {
      const result = await startMcpOAuth(server.name);
      await onChanged();
      if (result.authorizationUrl === null) return;
      await openAuthorization(result.authorizationUrl);
    });
  }

  function reconnect(): void {
    void run(async () => {
      await reconnectMcpServer(server.name);
      await onChanged();
    });
  }

  const action = serverAction();

  function serverAction(): { label: ConnectionActionLabel; run: () => void } {
    if (mcpServerNeedsSignIn(server) && oauth)
      return { label: MCP_SIGN_IN_ACTION, run: authenticate };
    if (server.enabled && server.status === MCP_CONNECTION_STATUS.failed)
      return { label: "Retry", run: reconnect };
    return { label: "Manage", run: onManage };
  }

  return (
    <SettingsDataRow
      columns="connection"
      lead={
        <BrandMark
          slug={resolveBrandSlug(
            server.name,
            server.transport.type === MCP_TRANSPORT_TYPE.http ? server.transport.url : null
          )}
          label={server.name}
          size={ICON.XL}
        />
      }
      title={server.name}
      sub={error ?? connectionSummary([server], `${serverPlace(server)}, ${toolLabel}`)}
      cell={<ConnectionStatus servers={[server]} />}
      end={
        <ConnectionAction
          label={action.label}
          title={server.name}
          disabled={busy}
          onClick={action.run}
        />
      }
    />
  );
}
