import { useState } from "react";
import type { McpServer } from "@arden-hq/protocol/mcp";
import {
  createMcpServer,
  reconnectMcpServer,
  removeMcpServer,
  startMcpOAuth,
  updateMcpServer
} from "@/api/mcp";
import { useMutationState } from "@/hooks/useMutationState";
import {
  SettingsError,
  SettingsPageAction,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { ConnectionSwitch } from "@/features/settings/components/mcp/connectionStatus";
import { SaveStatus } from "@/features/settings/components/SaveStatus";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { createTabs } from "@/components/ui/Tabs";
import { Input } from "@/components/ui/Input";
import {
  buildMcpTransportInput,
  emptySecretDraft,
  retainedSecretDrafts,
  secretDraftsValid,
  type McpSecretDraft
} from "@/features/settings/components/mcp/payload";
import {
  HttpFields,
  type McpAuthMode,
  StdioFields
} from "@/features/settings/components/mcp/transportFields";
import { OAuthStatus } from "@/features/settings/components/mcp/OAuthStatus";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { ToolsSection } from "@/features/settings/components/mcp/ToolsSection";
import { EventsSection } from "@/features/settings/components/mcp/EventsSection";
import { mcpToolSource } from "@/features/settings/components/mcp/toolSource";
import { Stack } from "@/components/layout/Layout";
import { MCP_AUTH_MODE, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";
import { DIALOG_MODE, type DialogMode } from "@/features/settings/lib/dialogMode";

type TransportType = (typeof MCP_TRANSPORT_TYPE)[keyof typeof MCP_TRANSPORT_TYPE];
const { Tabs, Tab } = createTabs<TransportType>();

export function ServerForm({
  mode,
  server,
  onClose,
  onSaved,
  onRemoved
}: {
  mode: DialogMode;
  server?: McpServer;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onRemoved?: () => Promise<void>;
}): React.JSX.Element {
  const { busy, saved, error, run } = useMutationState();
  const initialTransport = server?.transport;

  const [name, setName] = useState(server?.name ?? "");
  const [transport, setTransport] = useState<TransportType>(initialTransport?.type ?? "http");
  const [command, setCommand] = useState(
    initialTransport?.type === MCP_TRANSPORT_TYPE.stdio ? initialTransport.command : ""
  );
  const [argsList, setArgsList] = useState<string[]>(
    initialTransport?.type === MCP_TRANSPORT_TYPE.stdio && initialTransport.args.length > 0
      ? [...initialTransport.args]
      : [""]
  );
  const [environment, setEnvironment] = useState<McpSecretDraft[]>(
    initialTransport?.type === MCP_TRANSPORT_TYPE.stdio
      ? retainedSecretDrafts(initialTransport.environmentKeys)
      : [emptySecretDraft()]
  );
  const [url, setUrl] = useState(
    initialTransport?.type === MCP_TRANSPORT_TYPE.http ? initialTransport.url : ""
  );
  const [auth, setAuth] = useState<McpAuthMode>(
    initialTransport?.type === MCP_TRANSPORT_TYPE.http ? initialTransport.auth : "none"
  );
  const [headers, setHeaders] = useState<McpSecretDraft[]>(
    initialTransport?.type === MCP_TRANSPORT_TYPE.http
      ? retainedSecretDrafts(initialTransport.headerKeys)
      : [emptySecretDraft()]
  );

  const nameValid = /^[a-z][a-z0-9_-]{0,31}$/.test(name.trim());
  const transportValid =
    transport === MCP_TRANSPORT_TYPE.stdio
      ? command.trim().length > 0 && secretDraftsValid(environment)
      : url.trim().length > 0 && (auth !== MCP_AUTH_MODE.headers || secretDraftsValid(headers));
  const valid = nameValid && transportValid;

  function transportInput() {
    return transport === MCP_TRANSPORT_TYPE.stdio
      ? buildMcpTransportInput({
          type: "stdio",
          command,
          args: argsList,
          environment
        })
      : buildMcpTransportInput({ type: "http", url, auth, headers });
  }

  async function save() {
    if (!valid) return;
    await run(async () => {
      if (mode === DIALOG_MODE.add) {
        await createMcpServer({ name: name.trim(), transport: transportInput() });
      } else if (server) {
        await updateMcpServer(server.name, { transport: transportInput() });
      }
      await onSaved();
    });
  }

  async function reconnect() {
    if (!server) return;
    await run(async () => {
      await reconnectMcpServer(server.name);
      await onSaved();
    });
  }

  async function authenticate() {
    if (!server) return;
    await run(async () => {
      const result = await startMcpOAuth(server.name);
      await onSaved();
      if (!result.authorizationUrl) return;
      await openAuthorization(result.authorizationUrl);
    });
  }

  async function remove() {
    if (!server) return;
    await run(async () => {
      await removeMcpServer(server.name);
      await onRemoved?.();
    });
  }

  return (
    <div className="settings-subview">
      <SettingsSubPage
        title={mode === DIALOG_MODE.add ? "Add a connection" : (server?.name ?? "Connection")}
        backLabel="Connections"
        onBack={onClose}
      />
      {mode === DIALOG_MODE.edit && server && (
        <SettingsPageAction>
          <ConfirmAction
            label={`Remove ${server.name}`}
            description="Its tools stop working. You can add it again later."
            confirmLabel="Remove connection"
            busy={busy}
            triggerSize="md"
            onConfirm={() => void remove()}
          >
            Remove connection
          </ConfirmAction>
        </SettingsPageAction>
      )}
      {mode === DIALOG_MODE.edit && server && (
        <ConnectionSwitch title={server.name} servers={[server]} onChanged={onSaved} />
      )}

      <Stack gap="md">
        <Input
          label="Name"
          size="sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={mode === DIALOG_MODE.edit}
          placeholder="local_tools"
          spellCheck={false}
          className="font-mono"
          error={
            !nameValid && name.length > 0
              ? "Choose a name using lowercase letters, numbers, underscores, or hyphens."
              : undefined
          }
        />

        <Tabs variant="segmented" size="sm" value={transport} onChange={setTransport}>
          <Tab value="stdio">STDIO</Tab>
          <Tab value="http">Streamable HTTP</Tab>
        </Tabs>

        {transport === MCP_TRANSPORT_TYPE.stdio ? (
          <StdioFields
            command={command}
            onCommand={setCommand}
            argsList={argsList}
            onArgs={setArgsList}
            environment={environment}
            onEnvironment={setEnvironment}
          />
        ) : (
          <HttpFields
            url={url}
            onUrl={setUrl}
            headers={headers}
            onHeaders={setHeaders}
            auth={auth}
            onAuth={setAuth}
            oauthSection={
              mode === DIALOG_MODE.edit && server ? (
                <OAuthStatus
                  server={server}
                  busy={busy}
                  onReauthenticate={() => void authenticate()}
                />
              ) : undefined
            }
          />
        )}
      </Stack>

      {mode === DIALOG_MODE.edit && server && (
        <ToolsSection sources={[mcpToolSource(server.name)]} />
      )}
      {mode === DIALOG_MODE.edit && server && <EventsSection server={server.name} />}

      {error && <SettingsError title="Couldn’t update connection" message={error} />}

      <div className="flex items-center justify-end gap-3 pt-1">
        <SaveStatus busy={busy} saved={saved} />
        {mode === DIALOG_MODE.edit && (
          <Button size="md" onClick={() => void reconnect()} disabled={busy}>
            Reconnect
          </Button>
        )}
        <Button variant="primary" size="md" onClick={() => void save()} disabled={!valid || busy}>
          Save
        </Button>
      </div>
    </div>
  );
}
