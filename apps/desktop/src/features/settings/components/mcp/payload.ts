import { MCP_FOLDER, type McpSecretPatch, type McpTransportInput } from "@arden-hq/protocol/mcp";

export type McpSecretDraft =
  | { kind: "retain"; name: string }
  | { kind: "set"; name: string; value: string };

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
