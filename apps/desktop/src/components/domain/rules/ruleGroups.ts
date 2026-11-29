import { PERMISSION_RULE_ORIGIN } from "@arden-hq/protocol/permissions";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { PermissionRuleDecision, PermissionRuleItem } from "@arden-hq/protocol/permissions";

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
  rule.subject.kind === "words" && rule.list.kind !== "system" && mode !== "safe"
    ? "Off outside Auto"
    : undefined;
