import { PERMISSION_RULE_ORIGIN } from "@arden-hq/protocol/permissions";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { PermissionRuleDecision, PermissionRuleItem } from "@arden-hq/protocol/permissions";
import {
  PERMISSION_RULE_LIST_KIND,
  PERMISSION_RULE_SUBJECT_KIND
} from "@/lib/protocolValues/permissions";
import { CHAT_APPROVAL_MODE } from "@/lib/protocolValues/chat";

export const RULE_DECISIONS: readonly PermissionRuleDecision[] = ["allow", "ask", "never"];

export const rulesDeciding = (
  rules: readonly PermissionRuleItem[],
  decision: PermissionRuleDecision
): PermissionRuleItem[] =>
  rules
    .filter(
      (rule) => rule.decision === decision && rule.from.kind === PERMISSION_RULE_ORIGIN.standalone
    )
    .flatMap((rule) => [rule, ...compiledFrom(rules, rule)]);

const compiledFrom = (
  rules: readonly PermissionRuleItem[],
  words: PermissionRuleItem
): PermissionRuleItem[] =>
  rules.filter(
    (rule) => rule.from.kind === PERMISSION_RULE_ORIGIN.words && rule.from.rule_id === words.id
  );

export const ruleState = (rule: PermissionRuleItem, mode: ChatApprovalMode): string | undefined =>
  rule.subject.kind === PERMISSION_RULE_SUBJECT_KIND.words &&
  rule.list.kind !== PERMISSION_RULE_LIST_KIND.system &&
  mode !== CHAT_APPROVAL_MODE.safe
    ? "Off outside Auto"
    : undefined;
