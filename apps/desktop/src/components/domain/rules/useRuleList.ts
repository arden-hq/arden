import type { PermissionRuleDecision, PermissionRuleItem } from "@arden-hq/protocol/permissions";
import { decideRule, removeRule } from "@/api/permissions";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";

export type UseRuleListResult = {
  rules: PermissionRuleItem[] | undefined;
  readFailed: boolean;
  refresh: () => Promise<boolean>;
  failed: boolean;
  busy: (rule: PermissionRuleItem) => boolean;
  decide: (rule: PermissionRuleItem, decision: PermissionRuleDecision) => undefined;
  remove: (rule: PermissionRuleItem) => undefined;
  saved: (next: PermissionRuleItem[]) => void;
};

export function useRuleList(
  key: string,
  read: () => Promise<PermissionRuleItem[]>
): UseRuleListResult {
  const cached = useCachedRead(key, read, { epoch: usePermissionsRevision() });
  const writes = useMutationState();

  const write = (id: string, change: () => Promise<PermissionRuleItem[]>) =>
    void writes.runAs(id, async () => {
      const next = await change();
      cached.mutate(() => next);
    });

  return {
    rules: cached.value,
    readFailed: !cached.loading && cached.error !== null,
    refresh: cached.refresh,
    failed: writes.error !== null,
    busy: (rule: PermissionRuleItem) => writes.isBusy(rule.id),
    decide: (rule: PermissionRuleItem, decision: PermissionRuleDecision) =>
      write(rule.id, () => decideRule(rule.id, decision)),
    remove: (rule: PermissionRuleItem) => write(rule.id, () => removeRule(rule.id)),
    saved: (next: PermissionRuleItem[]) => {
      writes.reset();
      cached.mutate(() => next);
    }
  };
}
