import { SettingsRows } from "@/components/layout/SettingsRows";
import { ICON } from "@/lib/theme/icons";
import {
  mcpServerNeedsSignIn,
  type GitHubConnectionState,
  type McpPreset,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { useState, type FormEvent, type JSX, type ReactNode } from "react";
import {
  connectGitHub,
  disconnectGitHub,
  installMcpPreset,
  reconnectMcpServer,
  setGitHubReadOnly,
  startMcpOAuth
} from "@/api/mcp";
import { BrandMark } from "@/components/brand/BrandMark";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { SwitchControl } from "@/components/ui/SwitchControl";
import {
  ConnectionAction,
  ConnectionStatus,
  ConnectionEnabledRow
} from "@/features/settings/components/mcp/connectionStatus";
import {
  connectionFailure,
  connectionSummary
} from "@/features/settings/components/mcp/connectionFailure";
import { McpClientSetup } from "@/features/settings/components/mcp/McpClientSetup";
import { ToolsSection } from "@/features/settings/components/mcp/ToolsSection";
import { mcpToolSource } from "@/features/settings/components/mcp/toolSource";
import { CardBlock, Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsError,
  SettingsSettingRow,
  SettingsStatus,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import {
  GIT_HUB_CONNECTION_STATE_CONNECTION_SOURCE,
  MCP_CONNECTION_STATUS
} from "@/lib/protocolValues/mcp";

const TOKEN_PATTERN = /^[A-Za-z0-9_]{20,512}$/;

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
  const connected = (github?.connection ?? null) !== null && servers.length > 0;
  const failure = connected ? connectionFailure(servers) : null;

  function connect(): void {
    void run(async () => {
      const installed = await installMcpPreset(preset.id);
      const server = installed.servers[0];
      if (server === undefined) throw new Error("GitHub didn’t install. Try connecting again.");
      const authorization = await startMcpOAuth(server.name);
      await onChanged();
      if (authorization.authorizationUrl !== null)
        await openAuthorization(authorization.authorizationUrl);
    });
  }

  function retry(): void {
    void run(async () => {
      for (const server of servers.filter((candidate) => candidate.enabled))
        await reconnectMcpServer(server.name);
      await onChanged();
    });
  }

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug="github" label={preset.title} size={ICON.XL} />}
      title={preset.title}
      sub={
        error ??
        (connected ? connectionSummary(servers, accountLine(servers, github)) : preset.description)
      }
      cell={
        connected ? <ConnectionStatus servers={servers} /> : <SettingsStatus word="Not connected" />
      }
      end={
        <>
          {failure !== null && (
            <ConnectionAction label="Retry" title={preset.title} disabled={busy} onClick={retry} />
          )}
          <ConnectionAction
            label={connected ? "Manage" : "Connect"}
            title={preset.title}
            disabled={busy}
            onClick={connected ? onManage : connect}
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

function accountLine(
  servers: ReadonlyArray<McpServer>,
  github: GitHubConnectionState | undefined
): string {
  const login = accountLogin(servers);
  const method =
    github?.connection?.source === GIT_HUB_CONNECTION_STATE_CONNECTION_SOURCE.app
      ? "GitHub App"
      : "token";
  const parts = [login, method, github?.connection?.readOnly === false ? undefined : "Read-only"];
  return parts.filter((part) => part !== undefined).join(", ");
}

function accountLogin(servers: ReadonlyArray<McpServer>): string | undefined {
  return servers.find((server) => server.accountIdentity !== null)?.accountIdentity ?? undefined;
}

export function GitHubManage({
  preset,
  servers,
  github,
  onClose,
  onChanged
}: {
  preset: McpPreset;
  servers: ReadonlyArray<McpServer>;
  github: GitHubConnectionState | undefined;
  onClose: () => void;
  onChanged: () => Promise<void>;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const [replacing, setReplacing] = useState(false);
  const [readOnlyPending, setReadOnlyPending] = useState<boolean | null>(null);
  const connection = github?.connection ?? null;
  const connected = connection !== null && servers.length > 0;
  const failure = connected ? connectionFailure(servers) : null;
  const login = accountLogin(servers);
  const connectionLabel =
    connection?.source === GIT_HUB_CONNECTION_STATE_CONNECTION_SOURCE.app
      ? "GitHub App"
      : "Personal access token, ••••••••";
  const readOnly = readOnlyPending ?? connection?.readOnly ?? true;

  function retry(): void {
    void run(async () => {
      for (const server of servers.filter((candidate) => candidate.enabled))
        await reconnectMcpServer(server.name);
      await onChanged();
    });
  }

  function remove(): void {
    void run(async () => {
      await disconnectGitHub();
      await onChanged();
    });
  }

  const account = (signIn: ReactNode): JSX.Element => (
    <Section label="Account">
      {error !== null && <SettingsError title="Couldn’t update GitHub" message={error} />}
      <SettingsRows>
        <SettingsDataRow
          columns="account"
          title={login ?? "GitHub account"}
          sub={connected ? (failure ?? connectionLabel) : "Sign in to connect your repositories."}
          cell={
            connected ? (
              <ConnectionStatus servers={servers} />
            ) : (
              <SettingsStatus word="Not connected" />
            )
          }
          end={
            <>
              {(!connected || servers.some(mcpServerNeedsSignIn)) && signIn}
              {servers.some(
                (server) => server.enabled && server.status === MCP_CONNECTION_STATUS.failed
              ) && (
                <Button size="sm" disabled={busy} onClick={retry}>
                  Retry
                </Button>
              )}
              {connected && (
                <ConfirmAction
                  label="Disconnect GitHub"
                  description="GitHub tools stop working, and connection credentials are deleted from this Mac."
                  confirmLabel="Remove"
                  busy={busy}
                  onConfirm={remove}
                >
                  Remove
                </ConfirmAction>
              )}
            </>
          }
        />
        {connected && (
          <ConnectionEnabledRow title={preset.title} servers={servers} onChanged={onChanged} />
        )}
        {connected && (
          <SettingsSettingRow
            title="Read-only access"
            control={
              <SwitchControl
                checked={readOnly}
                disabled={busy}
                aria-label="Read-only"
                onChange={(next) => {
                  setReadOnlyPending(next);
                  void run(async () => {
                    await setGitHubReadOnly(next);
                    await onChanged();
                  }).finally(() => setReadOnlyPending(null));
                }}
              />
            }
          />
        )}
      </SettingsRows>
    </Section>
  );

  return (
    <div className="settings-subview">
      <SettingsSubPage title={preset.title} backLabel="Connections" onBack={onClose} />
      <McpClientSetup
        preset={preset}
        hasAccount={connected}
        onChanged={onChanged}
        advanced={
          replacing ? (
            <TokenForm
              onCancel={() => setReplacing(false)}
              onConnected={async () => {
                setReplacing(false);
                await onChanged();
              }}
            />
          ) : (
            <SettingsSettingRow
              title="Personal access token"
              control={
                <Button size="sm" onClick={() => setReplacing(true)}>
                  {connected ? "Replace with token" : "Paste token"}
                </Button>
              }
            />
          )
        }
      >
        {account}
      </McpClientSetup>
      {connected && <ToolsSection sources={servers.map((server) => mcpToolSource(server.name))} />}
    </div>
  );
}

function TokenForm({
  onCancel,
  onConnected
}: {
  onCancel: (() => void) | undefined;
  onConnected: () => Promise<void>;
}): JSX.Element {
  const { busy, error, run, fail } = useMutationState();
  const [token, setToken] = useState("");

  function submit(event: FormEvent): void {
    event.preventDefault();
    const trimmed = token.trim();
    if (!TOKEN_PATTERN.test(trimmed)) {
      fail("That doesn’t look like a GitHub token.");
      return;
    }
    void run(async () => {
      await connectGitHub(trimmed);
      setToken("");
      await onConnected();
    });
  }

  return (
    <CardBlock as="form" onSubmit={submit}>
      <p>Paste a GitHub personal access token. Arden keeps it in this Mac’s secure storage.</p>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Input
            className="font-mono"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="github_pat_… or ghp_…"
            aria-label="GitHub token"
            error={error ?? undefined}
          />
        </div>
        <Button type="submit" size="md" variant="primary" disabled={busy || token.trim() === ""}>
          {busy ? "Checking…" : "Connect"}
        </Button>
        {onCancel !== undefined && (
          <Button size="md" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </CardBlock>
  );
}
