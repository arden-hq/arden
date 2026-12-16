import { countOf } from "@arden-hq/std/count";
import { upperFirst } from "@arden-hq/std/text";
import {
  GUIDANCE_PREFERENCE,
  DECISION_WORD,
  PERMISSION_RULE_ORIGIN,
  RULE_DECISION_WORD,
  type PermissionRuleDecision,
  type PermissionRuleItem,
  type ScopedPermissionRules
} from "@arden-hq/protocol/permissions";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";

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

export const ruleCount = (rules: readonly PermissionRuleItem[]): number =>
  rules.filter((rule) => rule.from.kind === PERMISSION_RULE_ORIGIN.standalone).length;

export function inheritedRuleGroup(
  rules: readonly PermissionRuleItem[],
  spaceNames?: Readonly<Record<string, string>>
): { readonly label: string; readonly sharedOrigin: boolean } {
  const count = ruleCount(rules);
  const source = rules[0]?.list;
  if (source?.kind === "global" && rules.every((r) => r.list.kind === "global"))
    return { label: countOf(count, "global rule"), sharedOrigin: true };
  if (
    source?.kind === "space" &&
    rules.every((r) => r.list.kind === "space" && r.list.space_id === source.space_id)
  ) {
    const name = spaceNames?.[source.space_id];
    return {
      label: name ? `${countOf(count, "rule")} from ${name}` : countOf(count, "Space rule"),
      sharedOrigin: true
    };
  }
  return { label: countOf(count, "inherited rule"), sharedOrigin: false };
}

export const SETTINGS_GROUPS = [...RULE_DECISIONS, "words", "guidance"] as const;
export type SettingsRuleGroup = (typeof SETTINGS_GROUPS)[number];

export function settingsRules(
  rules: readonly PermissionRuleItem[],
  group: SettingsRuleGroup
): PermissionRuleItem[] {
  const standalone = rules.filter((rule) => rule.from.kind === PERMISSION_RULE_ORIGIN.standalone);
  if (group === "words" || group === "guidance")
    return standalone.flatMap((rule) => {
      if (rule.subject.kind !== "words") return [];
      const children = compiledFrom(rules, rule);
      if (!children.length) return group === "guidance" ? [rule] : [];
      return group === "words" ? [rule, ...children] : [];
    });
  return standalone.filter((rule) => rule.subject.kind !== "words" && rule.decision === group);
}

export function ruleState(
  rule: PermissionRuleItem,
  rules: readonly PermissionRuleItem[]
): string | undefined {
  if (rule.subject.kind === "words") {
    const count = compiledFrom(rules, rule).length;
    if (count) return countOf(count, "rule");
    const preference = GUIDANCE_PREFERENCE[rule.decision];
    return rule.list.kind === "system" ? `${preference} in Auto` : preference;
  }
  return rule.list.kind === "system" || rule.from.kind === PERMISSION_RULE_ORIGIN.words
    ? RULE_DECISION_WORD[rule.decision]
    : undefined;
}

const RULE_SUBJECT = {
  global: "your global rule",
  space: "the Space rule",
  automation: "this Automation’s rule",
  system: "the system rule"
} satisfies Record<PermissionRuleItem["list"]["kind"], string>;

const STATUS = {
  allow: DECISION_WORD.allowed,
  ask: "Asks first",
  never: "Blocked"
} satisfies Record<PermissionRuleDecision, string>;

const origin = (
  rule: PermissionRuleItem,
  spaceNames?: Readonly<Record<string, string>>
): string => {
  const name = rule.list.kind === "space" ? spaceNames?.[rule.list.space_id] : undefined;
  return name ? `the rule in ${name}` : RULE_SUBJECT[rule.list.kind];
};

export interface RuleSummary {
  readonly status: string;
  readonly detail: string | undefined;
  readonly hint?: string;
}

export const scopedRuleSummary = ({
  rule,
  scope,
  mode,
  spaceNames,
  sharedOrigin = false
}: {
  rule: PermissionRuleItem;
  sharedOrigin?: boolean;
  scope: ScopedPermissionRules;
  mode: ChatApprovalMode | undefined;
  spaceNames?: Readonly<Record<string, string>> | undefined;
}): RuleSummary => {
  const inherited = scope.inherited.some((item) => item.id === rule.id);
  const source = inherited && !sharedOrigin ? origin(rule, spaceNames) : undefined;
  const saved = RULE_DECISION_WORD[rule.decision];
  const result = (status: string, reason?: string, limited = false): RuleSummary => {
    let from = source && upperFirst(source);
    if (limited && inherited) from = from ? `${from} is set to ${saved}` : `Saved as ${saved}`;
    else if (from && rule.list.kind === "global") from = "Global";
    const detail = [from, reason].filter(Boolean).join(". ");
    return { status, detail: detail || undefined };
  };
  const limited = (status: string, reason?: string) => result(status, reason, true);
  const overridden = (by: PermissionRuleItem) =>
    limited(STATUS[by.decision], `Overridden by ${origin(by, spaceNames)}`);

  if (rule.subject.kind === "words") {
    const count = compiledFrom(inherited ? scope.inherited : scope.rules, rule).length;
    if (count) return result(countOf(count, "rule"));
    const status = mode === "safe" ? "Auto guidance" : "Auto guidance off";
    return {
      ...result(mode === undefined ? "Check mode" : status),
      hint: `${GUIDANCE_PREFERENCE[rule.decision]} in Auto only`
    };
  }
  const limit = scope.stricter.find((entry) => entry.rule_id === rule.id);
  const winner = limit && [...scope.rules, ...scope.inherited].find((item) => item.id === limit.by);
  if (limit && !winner) return result("Check rules", "Couldn’t find the stricter rule");
  if (rule.decision === "never") return result(STATUS.never);
  if (winner?.decision === "never") return overridden(winner);
  const blocked = scope.read_only.blocked.includes(rule.id);
  const readsOnly = scope.read_only.limited.includes(rule.id);
  if (mode === undefined && (blocked || readsOnly))
    return result("Check mode", `Saved as ${saved}`);
  if (mode === "read_only" && blocked) return limited(STATUS.never, "Read only mode");
  if (winner) return overridden(winner);
  if (mode === "read_only" && readsOnly)
    return rule.decision === "ask" ? result(STATUS.ask, "Reads only") : limited("Reads only");
  if (rule.decision === "ask") return result(STATUS.ask);
  if (scope.requires_approval.includes(rule.id)) {
    return limited(STATUS.ask, "Always requires approval");
  }
  return result(STATUS.allow);
};
