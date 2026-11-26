import type { ReactNode } from "react";
import type { McpHttpTransportInput } from "@arden-hq/protocol/mcp";
import { LabeledField } from "@/components/ui/LabeledField";
import { ListEditor, SecretEditor } from "@/features/settings/components/mcp/editors";
import { createTabs } from "@/components/ui/Tabs";
import { Input } from "@/components/ui/Input";
import type { McpSecretDraft } from "@/features/settings/components/mcp/payload";
import { MCP_AUTH_MODE } from "@/lib/protocolValues/mcp";

export type McpAuthMode = McpHttpTransportInput["auth"];
const { Tabs, Tab } = createTabs<McpAuthMode>();

export function StdioFields({
  command,
  onCommand,
  argsList,
  onArgs,
  environment,
  onEnvironment
}: {
  command: string;
  onCommand: (v: string) => void;
  argsList: string[];
  onArgs: (v: string[]) => void;
  environment: McpSecretDraft[];
  onEnvironment: (drafts: McpSecretDraft[]) => void;
}): React.JSX.Element {
  return (
    <>
      <Input
        label="Command to launch"
        size="sm"
        value={command}
        onChange={(e) => onCommand(e.target.value)}
        placeholder="openai-dev-mcp serve-sqlite"
        spellCheck={false}
        className="font-mono"
      />

      <LabeledField label="Arguments">
        <ListEditor
          values={argsList}
          onChange={onArgs}
          placeholder=""
          addLabel="Add argument"
          mono
        />
      </LabeledField>

      <LabeledField label="Environment variables">
        <SecretEditor
          drafts={environment}
          onChange={onEnvironment}
          addLabel="Add environment variable"
          valuePlaceholder="Secret value"
        />
      </LabeledField>
    </>
  );
}

export function HttpFields({
  url,
  onUrl,
  headers,
  onHeaders,
  auth,
  onAuth,
  oauthSection
}: {
  url: string;
  onUrl: (v: string) => void;
  headers: McpSecretDraft[];
  onHeaders: (drafts: McpSecretDraft[]) => void;
  auth: McpAuthMode;
  onAuth: (value: McpAuthMode) => void;
  oauthSection?: ReactNode;
}): React.JSX.Element {
  return (
    <>
      <Input
        label="URL"
        size="sm"
        value={url}
        onChange={(e) => onUrl(e.target.value)}
        placeholder="https://mcp.example.com/mcp"
        spellCheck={false}
        className="font-mono"
      />

      <LabeledField label="Auth">
        <Tabs variant="segmented" size="sm" value={auth} onChange={onAuth}>
          <Tab value="none">None</Tab>
          <Tab value="oauth">OAuth</Tab>
          <Tab value="headers">Headers</Tab>
        </Tabs>
      </LabeledField>

      {auth === MCP_AUTH_MODE.headers ? (
        <LabeledField label="Headers">
          <SecretEditor
            drafts={headers}
            onChange={onHeaders}
            addLabel="Add header"
            valuePlaceholder="Header value"
          />
        </LabeledField>
      ) : null}

      {auth === MCP_AUTH_MODE.oauth ? oauthSection : null}
    </>
  );
}
