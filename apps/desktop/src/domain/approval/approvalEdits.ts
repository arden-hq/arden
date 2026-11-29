import type { JsonValue } from "@arden-hq/protocol";

export type CallArguments = Readonly<Record<string, JsonValue>>;

const drafts = new Map<string, CallArguments>();

export function getApprovalEditsDraft(toolId: string): CallArguments | undefined {
  return drafts.get(toolId);
}

export function setApprovalEditsDraft(toolId: string, patch: CallArguments | undefined): void {
  if (patch === undefined) drafts.delete(toolId);
  else drafts.set(toolId, patch);
}

export function clearApprovalEditsDraft(toolId: string): void {
  drafts.delete(toolId);
}
