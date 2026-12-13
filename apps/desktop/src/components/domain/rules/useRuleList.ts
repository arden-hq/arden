import { useQuery } from "@tanstack/react-query";
import type {
  ScopedPermissionRules,
  PermissionRuleDecision,
  PermissionRuleItem
} from "@arden-hq/protocol/permissions";
import { decideRule, removeRule } from "@/api/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { queryClient } from "@/lib/data/queryClient";

export type UseRuleListResult = {
  rules: PermissionRuleItem[] | undefined;
  scoped: ScopedPermissionRules | undefined;
  readFailed: boolean;
  refreshing: boolean;
  refresh: () => Promise<boolean>;
  failed: boolean;
  busy: (rule: PermissionRuleItem) => boolean;
  decide: (rule: PermissionRuleItem, decision: PermissionRuleDecision) => undefined;
  remove: (rule: PermissionRuleItem) => undefined;
  saved: (next: PermissionRuleItem[]) => void;
};

export function useRuleList(
  key: string,
  read: () => Promise<PermissionRuleItem[] | ScopedPermissionRules>
): UseRuleListResult {
  const revision = usePermissionsRevision();
  const queryKey = ["rule-list", key, revision] as const;
  const cached = useQuery(
    {
      queryKey,
      queryFn: () => read(),
      placeholderData: (previous, query) => (query?.queryKey[1] === key ? previous : undefined)
    },
    queryClient
  );
  const writes = useMutationState();

  const scoped = Array.isArray(cached.data) ? undefined : cached.data;
  const saved = (rules: PermissionRuleItem[]) => {
    if (Array.isArray(cached.data)) queryClient.setQueryData(queryKey, rules);
  };
  const write = (id: string, change: () => Promise<PermissionRuleItem[]>) =>
    void writes.runAs(id, async () => saved(await change()));

  return {
    scoped,
    rules: Array.isArray(cached.data) ? cached.data : scoped?.rules.slice(),
    readFailed: !cached.isFetching && cached.error !== null,
    refreshing: cached.isFetching,
    refresh: () => cached.refetch().then((result) => !result.isError),
    failed: writes.error !== null,
    busy: (rule: PermissionRuleItem) =>
      cached.isFetching || cached.isError || writes.isBusy(rule.id),
    decide: (rule: PermissionRuleItem, decision: PermissionRuleDecision) =>
      write(rule.id, () => decideRule(rule.id, decision)),
    remove: (rule: PermissionRuleItem) => write(rule.id, () => removeRule(rule.id)),
    saved: (next: PermissionRuleItem[]) => {
      writes.reset();
      saved(next);
    }
  };
}
