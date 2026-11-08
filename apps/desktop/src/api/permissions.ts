import {
  type ApprovalMode,
  permissionDecoders,
  permissionRoutes,
  type CommandSandboxStatus,
  type NewPermissionRule,
  type PermissionRuleDecision,
  type PermissionRuleItem,
  type NewWordsRule,
  type PermissionRuleList,
  type PermissionWordsCompiled,
  type SessionPermission
} from "@arden-hq/protocol/permissions";
import { apiDecoded } from "@/api/core";

export function getSessionPermission(sessionId: string): Promise<SessionPermission> {
  return apiDecoded(permissionRoutes.session(sessionId), permissionDecoders.session);
}

const PERMISSIONS_EVENT = "arden-permissions-changed";

export function announcePermissionsChanged(): void {
  window.dispatchEvent(new CustomEvent(PERMISSIONS_EVENT));
}

export function onPermissionsChanged(listener: () => void): () => void {
  window.addEventListener(PERMISSIONS_EVENT, listener);
  return () => window.removeEventListener(PERMISSIONS_EVENT, listener);
}

export async function setSessionPermission(
  sessionId: string,
  mode: "read_only" | "ask" | "safe" | "allow"
): Promise<SessionPermission> {
  const saved = await apiDecoded(permissionRoutes.session(sessionId), permissionDecoders.session, {
    method: "PATCH",
    body: JSON.stringify({ approval_mode: mode })
  });
  return saved;
}

export async function getDefaultApprovalMode(): Promise<ApprovalMode> {
  const answer = await apiDecoded(permissionRoutes.defaultMode, permissionDecoders.defaultMode);
  return answer.approval_mode;
}

export async function setDefaultApprovalMode(mode: ApprovalMode): Promise<ApprovalMode> {
  const answer = await apiDecoded(permissionRoutes.defaultMode, permissionDecoders.defaultMode, {
    method: "PUT",
    body: JSON.stringify({ approval_mode: mode })
  });
  announcePermissionsChanged();
  return answer.approval_mode;
}

export async function listRules(): Promise<PermissionRuleItem[]> {
  const response = await apiDecoded(permissionRoutes.rules, permissionDecoders.rules);
  return [...response.rules];
}

export async function listSpaceRules(spaceId: string): Promise<PermissionRuleItem[]> {
  const response = await apiDecoded(permissionRoutes.spaceRules(spaceId), permissionDecoders.rules);
  return [...response.rules];
}

async function writeRules(
  path: string,
  init: { readonly method: "POST" | "PATCH" | "DELETE"; readonly body?: string }
): Promise<PermissionRuleItem[]> {
  const response = await apiDecoded(path, permissionDecoders.rules, init);
  announcePermissionsChanged();
  return [...response.rules];
}

export function saveRule(rule: NewPermissionRule): Promise<PermissionRuleItem[]> {
  return writeRules(permissionRoutes.rules, { method: "POST", body: JSON.stringify(rule) });
}

export async function compileRuleWords(
  text: string,
  list: PermissionRuleList
): Promise<PermissionWordsCompiled> {
  return apiDecoded(permissionRoutes.compileWords, permissionDecoders.wordsCompiled, {
    method: "POST",
    body: JSON.stringify({ text, list })
  });
}

export function saveWordsRule(rule: NewWordsRule): Promise<PermissionRuleItem[]> {
  return writeRules(permissionRoutes.saveWords, { method: "POST", body: JSON.stringify(rule) });
}

export function decideRule(
  id: string,
  decision: PermissionRuleDecision
): Promise<PermissionRuleItem[]> {
  return writeRules(permissionRoutes.rule(id), {
    method: "PATCH",
    body: JSON.stringify({ decision })
  });
}

export function removeRule(id: string): Promise<PermissionRuleItem[]> {
  return writeRules(permissionRoutes.rule(id), { method: "DELETE" });
}

export async function getCommandSandbox(): Promise<CommandSandboxStatus["status"]> {
  const response = await apiDecoded(
    permissionRoutes.commandSandbox,
    permissionDecoders.commandSandbox
  );
  return response.status;
}
