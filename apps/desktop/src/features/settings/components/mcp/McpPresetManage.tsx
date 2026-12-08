import {
  GITHUB_CONNECTION_SOURCE,
  mcpServerNeedsSignIn,
  type GitHubConnectionState,
  type McpPreset,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { SIGNAL_CONNECTION_ID } from "@arden-hq/protocol/signals";
import { useState, type FormEvent, type JSX, type ReactNode } from "react";
import { connectGitHub, disconnectGitHub, removeMcpServer, setGitHubReadOnly } from "@/api/mcp";
import { CardBlock, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { ConnectionEventsSection } from "@/features/settings/components/ConnectionEventsSection";
import {
  ConnectionEnabledRow,
  ConnectionStatus,
  EventsSection
} from "@/features/settings/components/mcp/connectionStatus";
import { McpClientSetup } from "@/features/settings/components/mcp/McpClientSetup";
import {
  SettingsDataRow,
  SettingsError,
  SettingsSettingRow,
  SettingsStatus,
  SettingsSubPage,
  SettingsSwitchRow
} from "@/features/settings/components/SettingsPage";
import { ToolsSection } from "@/features/settings/components/ToolsTab";
import { presetSignalConnectionId } from "@/features/settings/lib/connectionEvents";
import { MCP_PRESET_ANCHOR } from "@/features/settings/lib/settingsTarget";
import type { AppSettingsTargetId } from "@/lib/navigation/appDestination";
import {
  connectedGitHub,
  connectionFailure,
  mcpToolSource,
  reconnectEnabledServers,
  serverAccountIdentity,
  startPresetOAuth
} from "@/actions/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";

const TOKEN_PATTERN = /^[A-Za-z0-9_]{20,512}$/;

function PresetAccountSection({
  sectionLabel,
  anchor,
  errorTitle,
  error,
  title,
  sub,
  connected,
  servers,
  presetTitle,
  signIn,
  busy,
  disconnect,
  onRetry,
  onChanged,
  extraRows
}: {
  sectionLabel: string;
  anchor: AppSettingsTargetId;
  errorTitle: string;
  error: string | null;
  title: string;
  sub: string;
  connected: boolean;
  servers: ReadonlyArray<McpServer>;
  presetTitle: string;
  signIn: ReactNode;
  busy: boolean;
  disconnect: { label: string; description: string; confirmLabel: string; onConfirm: () => void };
  onRetry: () => void;
  onChanged: () => Promise<void>;
  extraRows?: ReactNode;
}) {
  return (
    <Section label={sectionLabel} anchor={anchor}>
      {error !== null && <SettingsError title={errorTitle} message={error} />}
      <SettingsRows>
        <SettingsDataRow
          columns="account"
          title={title}
          sub={sub}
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
              {servers.some((c) => c.enabled && c.status === "failed") && (
                <Button size="sm" disabled={busy} onClick={onRetry}>
                  Retry
                </Button>
              )}
              {connected && (
                <ConfirmAction
                  label={disconnect.label}
                  description={disconnect.description}
                  confirmLabel={disconnect.confirmLabel}
                  busy={busy}
                  onConfirm={disconnect.onConfirm}
                >
                  {disconnect.confirmLabel}
                </ConfirmAction>
              )}
            </>
          }
        />
        {connected && (
          <ConnectionEnabledRow title={presetTitle} servers={servers} onChanged={onChanged} />
        )}
        {extraRows}
      </SettingsRows>
    </Section>
  );
}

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
  const connected = server !== undefined;
  const signalConnectionId = presetSignalConnectionId(preset.id);

  const account = (signIn: ReactNode) => (
    <PresetAccountSection
      sectionLabel={preset.id === "slack" ? "Workspace" : "Account"}
      anchor={MCP_PRESET_ANCHOR[preset.id]}
      errorTitle="Couldn’t update connection"
      error={error}
      title={(server && serverAccountIdentity(server)) ?? `${preset.title} account`}
      sub={
        connectionFailure(servers) ?? (connected ? preset.title : "Sign in to connect on this Mac.")
      }
      connected={connected}
      servers={servers}
      presetTitle={preset.title}
      signIn={signIn}
      busy={busy}
      onRetry={() => void run(() => reconnectEnabledServers(servers, onChanged))}
      onChanged={onChanged}
      disconnect={{
        label: `Disconnect ${preset.title}`,
        description: `${preset.title} tools stop working. You can connect it again later.`,
        confirmLabel: "Disconnect",
        onConfirm: () =>
          void run(async () => {
            for (const c of servers) await removeMcpServer(c.name);
            await onDisconnected();
          })
      }}
    />
  );

  return (
    <Stack gap="view">
      <SettingsSubPage title={preset.title} backLabel="Connections" onBack={onClose} />
      {preset.id === "slack" ? (
        <McpClientSetup preset={preset} hasAccount={connected} onChanged={onChanged}>
          {account}
        </McpClientSetup>
      ) : (
        account(
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(() =>
                startPresetOAuth(
                  preset.id,
                  servers,
                  "The connection couldn’t be installed.",
                  onChanged
                )
              )
            }
          >
            Sign in
          </Button>
        )
      )}
      {connected && signalConnectionId !== undefined && (
        <ConnectionEventsSection
          connectionId={signalConnectionId}
          connectionTitle={preset.title}
          authLapsed={servers.some(mcpServerNeedsSignIn)}
          connectionDisabled={servers.every((c) => !c.enabled)}
        />
      )}
      {connected && <ToolsSection sources={servers.map((c) => mcpToolSource(c.name))} />}
      {connected && <EventsSection server={server.name} />}
    </Stack>
  );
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
  const connection = connectedGitHub(github);
  const connected = connection !== undefined && servers.length > 0;
  const failure = connected ? connectionFailure(servers) : null;
  const login = servers.flatMap((s) => serverAccountIdentity(s) ?? [])[0];
  const label =
    connection?.source === GITHUB_CONNECTION_SOURCE.app
      ? "GitHub App"
      : "Personal access token, ••••••••";

  return (
    <Stack gap="view">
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
        {(signIn) => (
          <PresetAccountSection
            sectionLabel="Account"
            anchor={MCP_PRESET_ANCHOR[preset.id]}
            errorTitle="Couldn’t update GitHub"
            error={error}
            title={login ?? "GitHub account"}
            sub={connected ? (failure ?? label) : "Sign in to connect your repositories."}
            connected={connected}
            servers={servers}
            presetTitle={preset.title}
            signIn={signIn}
            busy={busy}
            onRetry={() => void run(() => reconnectEnabledServers(servers, onChanged))}
            onChanged={onChanged}
            disconnect={{
              label: "Disconnect GitHub",
              description:
                "GitHub tools stop working, and connection credentials are deleted from this Mac.",
              confirmLabel: "Remove",
              onConfirm: () =>
                void run(async () => {
                  await disconnectGitHub();
                  await onChanged();
                })
            }}
            extraRows={
              connected && (
                <SettingsSwitchRow
                  title="Read-only access"
                  ariaLabel="Read-only"
                  checked={readOnlyPending ?? connection?.readOnly ?? true}
                  disabled={busy}
                  onChange={(next) => {
                    setReadOnlyPending(next);
                    void run(async () => {
                      await setGitHubReadOnly(next);
                      await onChanged();
                    }).finally(() => setReadOnlyPending(null));
                  }}
                />
              )
            }
          />
        )}
      </McpClientSetup>
      {connected && (
        <ConnectionEventsSection
          connectionId={SIGNAL_CONNECTION_ID.github}
          connectionTitle={preset.title}
          authLapsed={servers.some(mcpServerNeedsSignIn)}
          connectionDisabled={servers.every((s) => !s.enabled)}
        />
      )}
      {connected && <ToolsSection sources={servers.map((s) => mcpToolSource(s.name))} />}
    </Stack>
  );
}

function TokenForm({
  onCancel,
  onConnected
}: {
  onCancel: () => void;
  onConnected: () => Promise<void>;
}) {
  const { busy, error, run, fail } = useMutationState();
  const [token, setToken] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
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
  };
  return (
    <CardBlock as="form" onSubmit={submit}>
      <p>Paste a GitHub personal access token. Arden keeps it in this Mac’s secure storage.</p>
      <Stack row nowrap align="start">
        <div className="min-w-0 flex-1">
          <Input
            className="font-mono"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="github_pat_… or ghp_…"
            aria-label="GitHub token"
            error={error ?? undefined}
          />
        </div>
        <Button type="submit" size="md" variant="primary" disabled={busy || token.trim() === ""}>
          {busy ? "Checking…" : "Connect"}
        </Button>
        <Button size="md" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </Stack>
    </CardBlock>
  );
}
