import {
  MCP_OAUTH_START,
  type McpHttpTransportInput,
  type McpServer
} from "@arden-hq/protocol/mcp";
import clsx from "clsx";
import { useState, type ComponentProps } from "react";
import {
  createMcpServer,
  reconnectMcpServer,
  removeMcpServer,
  startMcpOAuth,
  updateMcpServer
} from "@/api/mcp";
import { Trash2 } from "@/components/icons";
import { FieldRow } from "@/components/layout/FieldRow";
import { CardBlock, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { statusWord } from "@/domain/status/statusWord";
import {
  ConnectionSwitch,
  EventsSection
} from "@/features/settings/components/mcp/connectionStatus";
import {
  SaveStatus,
  SettingsError,
  SettingsPageAction,
  SettingsSegmented,
  SettingsSettingRow,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { ToolsSection } from "@/features/settings/components/ToolsTab";
import { DIALOG_MODE, type DialogMode } from "@/features/settings/lib/dialogMode";
import {
  buildMcpTransportInput,
  emptySecretDraft,
  mcpToolSource,
  retainedSecretDrafts,
  secretDraftsValid,
  serverDetailText,
  type McpSecretDraft
} from "@/actions/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { ICON } from "@/lib/theme/icons";

type TransportType = "stdio" | "http";
type McpAuthMode = McpHttpTransportInput["auth"];

const TRANSPORT_OPTIONS: ReadonlyArray<{ value: TransportType; label: string }> = [
  { value: "stdio", label: "STDIO" },
  { value: "http", label: "Streamable HTTP" }
];
const AUTH_OPTIONS: ReadonlyArray<{ value: McpAuthMode; label: string }> = [
  { value: "none", label: "None" },
  { value: "oauth", label: "OAuth" },
  { value: "headers", label: "Headers" }
];

const MonoInput = ({ className, ...props }: ComponentProps<typeof Input>) => (
  <Input size="sm" spellCheck={false} className={clsx("font-mono", className)} {...props} />
);
const RemoveBtn = ({ onClick }: { onClick: () => void }) => (
  <Button iconOnly size="lg" iconTone="faint" onClick={onClick} aria-label="Remove">
    <Trash2 size={ICON.SM} />
  </Button>
);
const updateAt = <T,>(list: T[], i: number, value: T) =>
  list.map((x, idx) => (idx === i ? value : x));
const removeAt = <T,>(list: T[], i: number, fallback: () => T) => {
  const next = list.filter((_, idx) => idx !== i);
  return next.length === 0 ? [fallback()] : next;
};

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
  const initial = server?.transport;
  const [name, setName] = useState(server?.name ?? "");
  const [transport, setTransport] = useState<TransportType>(initial?.type ?? "http");
  const [command, setCommand] = useState(initial?.type === "stdio" ? initial.command : "");
  const [argsList, setArgsList] = useState<string[]>(
    initial?.type === "stdio" && initial.args.length > 0 ? [...initial.args] : [""]
  );
  const [environment, setEnvironment] = useState<McpSecretDraft[]>(
    initial?.type === "stdio" ? retainedSecretDrafts(initial.environmentKeys) : [emptySecretDraft()]
  );
  const [url, setUrl] = useState(initial?.type === "http" ? initial.url : "");
  const [auth, setAuth] = useState<McpAuthMode>(initial?.type === "http" ? initial.auth : "none");
  const [headers, setHeaders] = useState<McpSecretDraft[]>(
    initial?.type === "http" ? retainedSecretDrafts(initial.headerKeys) : [emptySecretDraft()]
  );

  const nameValid = /^[a-z][a-z0-9_-]{0,31}$/.test(name.trim());
  const valid =
    nameValid &&
    (transport === "stdio"
      ? command.trim().length > 0 && secretDraftsValid(environment)
      : url.trim().length > 0 && (auth !== "headers" || secretDraftsValid(headers)));

  const transportInput = () =>
    transport === "stdio"
      ? buildMcpTransportInput({ type: "stdio", command, args: argsList, environment })
      : buildMcpTransportInput({ type: "http", url, auth, headers });

  const save = () => {
    if (!valid) return;
    void run(async () => {
      if (mode === DIALOG_MODE.add)
        await createMcpServer({ name: name.trim(), transport: transportInput() });
      else if (server) await updateMcpServer(server.name, { transport: transportInput() });
      await onSaved();
    });
  };

  const authenticate = () => {
    if (!server) return;
    void run(async () => {
      const result = await startMcpOAuth(server.name);
      await onSaved();
      if (result.status === MCP_OAUTH_START.pending)
        await openAuthorization(result.authorizationUrl);
    });
  };

  const isEdit = mode === DIALOG_MODE.edit && server !== undefined;

  return (
    <Stack gap="view">
      <SettingsSubPage
        title={mode === DIALOG_MODE.add ? "Add a connection" : (server?.name ?? "Connection")}
        backLabel="Connections"
        onBack={onClose}
      />
      {isEdit && (
        <SettingsPageAction>
          <ConfirmAction
            label={`Remove ${server.name}`}
            description="Its tools stop working. You can add it again later."
            confirmLabel="Remove connection"
            busy={busy}
            triggerSize="md"
            onConfirm={() =>
              void run(async () => {
                await removeMcpServer(server.name);
                await onRemoved?.();
              })
            }
          >
            Remove connection
          </ConfirmAction>
        </SettingsPageAction>
      )}
      {isEdit && <ConnectionSwitch title={server.name} servers={[server]} onChanged={onSaved} />}

      <Section label="Server">
        <SettingsRows>
          <CardBlock>
            <MonoInput
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={mode === DIALOG_MODE.edit}
              placeholder="local_tools"
              error={
                !nameValid && name.length > 0
                  ? "Choose a name using lowercase letters, numbers, underscores, or hyphens."
                  : undefined
              }
            />

            {transport === "stdio" ? (
              <>
                <MonoInput
                  label="Command to launch"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="openai-dev-mcp serve-sqlite"
                />
                <LabeledField label="Arguments">
                  <Stack>
                    {argsList.map((v, i) => (
                      <FieldRow
                        key={i}
                        fields={[
                          <MonoInput
                            type="text"
                            value={v}
                            onChange={(e) => setArgsList(updateAt(argsList, i, e.target.value))}
                            placeholder=""
                            aria-label={` ${i + 1}`}
                          />
                        ]}
                        ends={[
                          <RemoveBtn onClick={() => setArgsList(removeAt(argsList, i, () => ""))} />
                        ]}
                      />
                    ))}
                    <Button variant="ghost" onClick={() => setArgsList([...argsList, ""])}>
                      Add argument
                    </Button>
                  </Stack>
                </LabeledField>
                <LabeledField label="Environment variables">
                  <SecretEditor
                    drafts={environment}
                    onChange={setEnvironment}
                    addLabel="Add environment variable"
                    valuePlaceholder="Secret value"
                  />
                </LabeledField>
              </>
            ) : (
              <MonoInput
                label="URL"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
              />
            )}
          </CardBlock>
          <SettingsSettingRow
            title="Transport"
            control={
              <SettingsSegmented
                label="Transport"
                size="sm"
                value={transport}
                options={TRANSPORT_OPTIONS}
                onChange={setTransport}
              />
            }
          />
          {transport === "http" && (
            <SettingsSettingRow
              title="Auth"
              control={
                <SettingsSegmented
                  label="Auth"
                  size="sm"
                  value={auth}
                  options={AUTH_OPTIONS}
                  onChange={setAuth}
                />
              }
            />
          )}
          {transport === "http" && auth === "headers" && (
            <CardBlock>
              <LabeledField label="Headers">
                <SecretEditor
                  drafts={headers}
                  onChange={setHeaders}
                  addLabel="Add header"
                  valuePlaceholder="Header value"
                />
              </LabeledField>
            </CardBlock>
          )}
          {transport === "http" && auth === "oauth" && isEdit && (
            <OAuthStatus server={server} busy={busy} onReauthenticate={authenticate} />
          )}
        </SettingsRows>
      </Section>

      {isEdit && <ToolsSection sources={[mcpToolSource(server.name)]} />}
      {isEdit && <EventsSection server={server.name} />}
      {error && <SettingsError title="Couldn’t update connection" message={error} />}

      <Stack row nowrap end gap="md">
        <SaveStatus busy={busy} saved={saved} />
        {isEdit && (
          <Button
            size="md"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await reconnectMcpServer(server.name);
                await onSaved();
              })
            }
          >
            Reconnect
          </Button>
        )}
        <Button variant="primary" size="md" onClick={save} disabled={!valid || busy}>
          Save
        </Button>
      </Stack>
    </Stack>
  );
}

function OAuthStatus({
  server,
  busy,
  onReauthenticate
}: {
  server: McpServer;
  busy: boolean;
  onReauthenticate: () => void;
}) {
  const connected = server.status === "connected";
  const status = statusWord(connected ? "connected" : "signedOut", {
    signedOut: "Sign in required"
  });
  const signIn = connected
    ? { key: "reauth", text: "Re-authenticate" }
    : { key: "signin", text: "Sign in" };
  return (
    <SettingsSettingRow
      title={status === null ? "OAuth" : `OAuth, ${status}`}
      detail={serverDetailText(server)}
      control={
        <Button size="sm" onClick={onReauthenticate} disabled={busy}>
          <BlurSwap swapKey={busy ? "busy" : signIn.key}>{busy ? "…" : signIn.text}</BlurSwap>
        </Button>
      }
    />
  );
}

function SecretEditor({
  drafts,
  onChange,
  addLabel,
  valuePlaceholder
}: {
  drafts: McpSecretDraft[];
  onChange: (drafts: McpSecretDraft[]) => void;
  addLabel: string;
  valuePlaceholder: string;
}) {
  return (
    <Stack>
      {drafts.map((draft, i) =>
        draft.kind === "retain" ? (
          <FieldRow
            key={`${draft.name}:${i}`}
            fields={[
              <MonoInput value={draft.name} aria-label={`Retained secret ${i + 1}`} disabled />
            ]}
            ends={[
              <Button
                size="sm"
                variant="quiet"
                onClick={() =>
                  onChange(updateAt(drafts, i, { kind: "set", name: draft.name, value: "" }))
                }
              >
                Replace
              </Button>,
              <RemoveBtn onClick={() => onChange(removeAt(drafts, i, emptySecretDraft))} />
            ]}
          />
        ) : (
          <FieldRow
            key={i}
            fields={[
              <MonoInput
                value={draft.name}
                onChange={(e) => onChange(updateAt(drafts, i, { ...draft, name: e.target.value }))}
                placeholder="Name"
                aria-label={`Secret name ${i + 1}`}
              />,
              <MonoInput
                type="password"
                value={draft.value}
                onChange={(e) => onChange(updateAt(drafts, i, { ...draft, value: e.target.value }))}
                placeholder={valuePlaceholder}
                aria-label={`${valuePlaceholder} ${i + 1}`}
              />
            ]}
            ends={[<RemoveBtn onClick={() => onChange(removeAt(drafts, i, emptySecretDraft))} />]}
          />
        )
      )}
      <Button variant="ghost" onClick={() => onChange([...drafts, emptySecretDraft()])}>
        {addLabel}
      </Button>
    </Stack>
  );
}
