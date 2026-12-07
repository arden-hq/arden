import {
  GITHUB_CONNECTION,
  MCP_ACCOUNT,
  MCP_FOLDER,
  MCP_OAUTH_START,
  MCP_SERVER_DETAIL,
  MCP_SERVER_PRESET,
  MCP_SIGN_IN_ACTION,
  type GitHubConnectionState,
  type McpOAuthStartResponse,
  type McpPresetId,
  type McpSecretPatch,
  type McpServer,
  type McpTransportInput
} from "@arden-hq/protocol/mcp";
import { installMcpPreset, reconnectMcpServer, startMcpOAuth } from "@/api/mcp";
import { openAuthorization } from "@/lib/desktop/openAuthorization";

type McpClientImportFailureReason = "invalid_file" | "storage";

export type McpClientImportReceipt =
  | { readonly status: "cancelled" }
  | { readonly status: "configured" }
  | { readonly status: "failed"; readonly reason: McpClientImportFailureReason };

export type McpClientApp = "slack" | "github";

export const MCP_PRESET_CATEGORY = {
  engineering: "engineering",
  workspace: "workspace",
  data: "data"
} as const;

export type McpPresetCategory = (typeof MCP_PRESET_CATEGORY)[keyof typeof MCP_PRESET_CATEGORY];

export const MCP_PRESET_CATEGORIES: ReadonlyArray<{
  readonly id: McpPresetCategory;
  readonly label: string;
}> = [
  { id: MCP_PRESET_CATEGORY.engineering, label: "Engineering" },
  { id: MCP_PRESET_CATEGORY.workspace, label: "Workspace" },
  { id: MCP_PRESET_CATEGORY.data, label: "Data & payments" }
];

export const MCP_PRESET_CATEGORY_BY_ID: Record<McpPresetId, McpPresetCategory> = {
  cloudflare: MCP_PRESET_CATEGORY.engineering,
  github: MCP_PRESET_CATEGORY.engineering,
  gitlab: MCP_PRESET_CATEGORY.engineering,
  granola: MCP_PRESET_CATEGORY.workspace,
  linear: MCP_PRESET_CATEGORY.engineering,
  notion: MCP_PRESET_CATEGORY.workspace,
  posthog: MCP_PRESET_CATEGORY.data,
  sentry: MCP_PRESET_CATEGORY.engineering,
  slack: MCP_PRESET_CATEGORY.workspace,
  stripe: MCP_PRESET_CATEGORY.data,
  supabase: MCP_PRESET_CATEGORY.data,
  vercel: MCP_PRESET_CATEGORY.engineering
};

export const mcpPresetCategory = (id: McpPresetId): McpPresetCategory =>
  MCP_PRESET_CATEGORY_BY_ID[id];

const CONNECTION_ACTION_LABEL = {
  connect: "Connect",
  retry: "Retry",
  manage: "Manage",
  openSkill: "Open Skill",
  signIn: MCP_SIGN_IN_ACTION,
  setUp: "Set up",
  pasteToken: "Paste token"
} as const;
export type ConnectionActionLabel =
  (typeof CONNECTION_ACTION_LABEL)[keyof typeof CONNECTION_ACTION_LABEL];

export function mcpClientImportError(reason: McpClientImportFailureReason, title: string): string {
  return reason === "invalid_file"
    ? `Choose a JSON file with "clientId" and "clientSecret" from your ${title} app.`
    : "App credentials couldn’t be saved. Restart Arden and try again.";
}

export const mcpToolSource = (serverName: string): string => `mcp:${serverName}`;

export const isCustomServer = (server: McpServer): boolean =>
  server.preset.kind === MCP_SERVER_PRESET.custom;

export const isServerOfPreset = (server: McpServer, id: McpPresetId): boolean =>
  server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === id;

type ConnectedGitHub = Extract<
  GitHubConnectionState["connection"],
  { readonly kind: typeof GITHUB_CONNECTION.connected }
>;

export const connectedGitHub = (
  github: GitHubConnectionState | undefined
): ConnectedGitHub | undefined =>
  github?.connection.kind === GITHUB_CONNECTION.connected ? github.connection : undefined;

export const serverAccountIdentity = (server: McpServer): string | undefined =>
  server.account.kind === MCP_ACCOUNT.identified ? server.account.identity : undefined;

export const serverDetailText = (server: McpServer): string | undefined =>
  server.detail.kind === MCP_SERVER_DETAIL.shown ? server.detail.text : undefined;

const GENERIC_CONNECTION_FAILURE = "Couldn’t connect. Try again in a moment.";

export function connectionFailure(servers: ReadonlyArray<McpServer>): string | null {
  const failed = servers.find((server) => server.enabled && server.status === "failed");
  return failed === undefined ? null : (serverDetailText(failed) ?? null);
}

export function connectionSummary(servers: ReadonlyArray<McpServer>, fallback: string): string {
  const failure = connectionFailure(servers);
  return failure === null || failure === GENERIC_CONNECTION_FAILURE ? fallback : failure;
}

export async function openPendingAuthorization(start: McpOAuthStartResponse): Promise<void> {
  if (start.status === MCP_OAUTH_START.pending) await openAuthorization(start.authorizationUrl);
}

export async function reconnectEnabledServers(
  servers: ReadonlyArray<McpServer>,
  onChanged: () => Promise<void>
): Promise<void> {
  for (const server of servers.filter((candidate) => candidate.enabled))
    await reconnectMcpServer(server.name);
  await onChanged();
}

export async function startPresetOAuth(
  presetId: McpPresetId,
  servers: ReadonlyArray<McpServer>,
  errorMessage: string,
  onChanged: () => Promise<void>
): Promise<void> {
  const targets = servers.length > 0 ? servers : (await installMcpPreset(presetId)).servers;
  const target = targets.find((candidate) => candidate.enabled) ?? targets[0];
  if (target === undefined) throw new Error(errorMessage);
  const result = await startMcpOAuth(target.name);
  await onChanged();
  await openPendingAuthorization(result);
}

export type McpSecretDraft =
  | { kind: "retain"; name: string }
  | { kind: "set"; name: string; value: string };

export type McpTransportDraft =
  | { type: "stdio"; command: string; args: string[]; environment: McpSecretDraft[] }
  | { type: "http"; url: string; auth: "none" | "oauth" | "headers"; headers: McpSecretDraft[] };

export const emptySecretDraft = (): McpSecretDraft => ({ kind: "set", name: "", value: "" });

export const retainedSecretDrafts = (names: ReadonlyArray<string>): McpSecretDraft[] =>
  names.length > 0 ? names.map((name) => ({ kind: "retain", name })) : [emptySecretDraft()];

export function secretDraftsValid(drafts: ReadonlyArray<McpSecretDraft>): boolean {
  const names = new Set<string>();
  for (const draft of drafts) {
    const name = draft.name.trim();
    if (draft.kind === "set" && name.length === 0 && draft.value.length === 0) continue;
    if (name.length === 0 || names.has(name)) return false;
    if (draft.kind === "set" && draft.value.length === 0) return false;
    names.add(name);
  }
  return true;
}

function toMcpSecretPatch(drafts: ReadonlyArray<McpSecretDraft>): McpSecretPatch {
  const set: Record<string, string> = {};
  const retain: string[] = [];
  for (const draft of drafts) {
    const name = draft.name.trim();
    if (!name) continue;
    if (draft.kind === "retain") retain.push(name);
    else if (draft.value) set[name] = draft.value;
  }
  return { set, retain };
}

export function buildMcpTransportInput(draft: McpTransportDraft): McpTransportInput {
  if (draft.type === "stdio") {
    return {
      type: "stdio",
      command: draft.command.trim(),
      args: draft.args.map((argument) => argument.trim()).filter(Boolean),
      environment: toMcpSecretPatch(draft.environment),
      cwd: { kind: MCP_FOLDER.keep }
    };
  }
  return {
    type: "http",
    url: draft.url.trim(),
    auth: draft.auth,
    headers: draft.auth === "headers" ? toMcpSecretPatch(draft.headers) : { set: {}, retain: [] }
  };
}
