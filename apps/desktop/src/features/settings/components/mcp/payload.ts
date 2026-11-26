import type { ValueTable } from "@/lib/valueTable";
import { MCP_FOLDER, type McpSecretPatch, type McpTransportInput } from "@arden-hq/protocol/mcp";
import { MCP_AUTH_MODE, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";

export type McpSecretDraft =
  | { kind: "retain"; name: string }
  | { kind: "set"; name: string; value: string };

export const MCP_SECRET_DRAFT_KIND: ValueTable<McpSecretDraft["kind"]> = {
  set: "set",
  retain: "retain"
};

export type McpTransportDraft =
  | {
      type: "stdio";
      command: string;
      args: string[];
      environment: McpSecretDraft[];
    }
  | {
      type: "http";
      url: string;
      auth: "none" | "oauth" | "headers";
      headers: McpSecretDraft[];
    };

export function emptySecretDraft(): McpSecretDraft {
  return { kind: "set", name: "", value: "" };
}

export function retainedSecretDrafts(names: ReadonlyArray<string>): McpSecretDraft[] {
  return names.length > 0 ? names.map((name) => ({ kind: "retain", name })) : [emptySecretDraft()];
}

export function secretDraftsValid(drafts: ReadonlyArray<McpSecretDraft>): boolean {
  const names = new Set<string>();
  for (const draft of drafts) {
    const name = draft.name.trim();
    if (draft.kind === MCP_SECRET_DRAFT_KIND.set && name.length === 0 && draft.value.length === 0)
      continue;
    if (name.length === 0 || names.has(name)) return false;
    if (draft.kind === MCP_SECRET_DRAFT_KIND.set && draft.value.length === 0) return false;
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
    if (draft.kind === MCP_SECRET_DRAFT_KIND.retain) retain.push(name);
    else if (draft.value) set[name] = draft.value;
  }

  return { set, retain };
}

export function buildMcpTransportInput(draft: McpTransportDraft): McpTransportInput {
  if (draft.type === MCP_TRANSPORT_TYPE.stdio) {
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
    headers:
      draft.auth === MCP_AUTH_MODE.headers
        ? toMcpSecretPatch(draft.headers)
        : { set: {}, retain: [] }
  };
}
