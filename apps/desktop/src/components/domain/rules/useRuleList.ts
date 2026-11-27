import { useQuery } from "@tanstack/react-query";
import type { PermissionRuleDecision, PermissionRuleItem } from "@arden-hq/protocol/permissions";
import { decideRule, removeRule } from "@/api/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { queryClient } from "@/lib/data/queryClient";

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
  const revision = usePermissionsRevision();
  const queryKey = ["rule-list", key, revision] as const;
  const cached = useQuery(
    {
      queryKey,
      queryFn: () => read()
    },
    queryClient
  );
  const writes = useMutationState();

  const write = (id: string, change: () => Promise<PermissionRuleItem[]>) =>
    void writes.runAs(id, async () => {
      const next = await change();
      queryClient.setQueryData(queryKey, next);
    });

  return {
    rules: cached.data,
    readFailed: !cached.isFetching && cached.error !== null,
    refresh: () => cached.refetch().then((result) => !result.isError),
    failed: writes.error !== null,
    busy: (rule: PermissionRuleItem) => writes.isBusy(rule.id),
    decide: (rule: PermissionRuleItem, decision: PermissionRuleDecision) =>
      write(rule.id, () => decideRule(rule.id, decision)),
    remove: (rule: PermissionRuleItem) => write(rule.id, () => removeRule(rule.id)),
    saved: (next: PermissionRuleItem[]) => {
      writes.reset();
      queryClient.setQueryData(queryKey, next);
    }
  };
}
