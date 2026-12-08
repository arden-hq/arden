import { MCP_SIGN_IN_ACTION, mcpServerNeedsSignIn, type McpServer } from "@arden-hq/protocol/mcp";
import { countOf } from "@arden-hq/std/count";
import type { JSX } from "react";
import { reconnectMcpServer, startMcpOAuth } from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import { resolveBrandSlug } from "@/components/brand/resolveBrandSlug";
import {
  ConnectionActions,
  ConnectionStatus
} from "@/features/settings/components/mcp/connectionStatus";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import {
  connectionSummary,
  openPendingAuthorization,
  type ConnectionActionLabel
} from "@/actions/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";

function serverPlace(server: McpServer): string {
  if (server.transport.type === "stdio") return server.transport.command;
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
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const oauth = server.transport.type === "http" && server.transport.auth === "oauth";

  let action: { label: ConnectionActionLabel; run: () => void } | undefined;
  if (mcpServerNeedsSignIn(server) && oauth) {
    action = {
      label: MCP_SIGN_IN_ACTION,
      run: () =>
        void run(async () => {
          const result = await startMcpOAuth(server.name);
          await onChanged();
          await openPendingAuthorization(result);
        })
    };
  } else if (server.enabled && server.status === "failed") {
    action = {
      label: "Retry",
      run: () =>
        void run(async () => {
          await reconnectMcpServer(server.name);
          await onChanged();
        })
    };
  }

  const rowAction =
    action === undefined
      ? { onOpen: onManage }
      : {
          end: (
            <ConnectionActions
              title={server.name}
              action={action}
              disabled={busy}
              onManage={onManage}
            />
          )
        };

  return (
    <SettingsDataRow
      columns="connection"
      lead={
        <BrandMark
          slug={resolveBrandSlug(
            server.name,
            server.transport.type === "http" ? server.transport.url : null
          )}
          label={server.name}
          size={ICON.XL}
        />
      }
      title={server.name}
      sub={
        error ??
        connectionSummary(
          [server],
          `${serverPlace(server)}, ${countOf(server.tools.length, "tool")}`
        )
      }
      cell={<ConnectionStatus servers={[server]} />}
      {...rowAction}
    />
  );
}
