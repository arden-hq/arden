import { approvalModeOf } from "@/domain/approval/approvalModes";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { type PermissionRuleList, type PermissionRuleItem } from "@arden-hq/protocol/permissions";
import { Plus } from "@/components/icons";
import { Card, Section, Stack } from "@/components/layout/Layout";
import { Text } from "@/components/layout/Text";
import { SpaceListCard } from "@/components/layout/SpacePeekLayout";
import { Button } from "@/components/ui/Button";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { Tooltip } from "@/components/ui/Tooltip";
import { ruleSentence, ruleText } from "@/domain/approval/ruleSentence";
import { ICON } from "@/lib/theme/icons";
import { AddRule } from "./AddRule";
import { PermissionRuleRow, type RuleRowChassis } from "./PermissionRuleRow";
import {
  RULE_DECISIONS,
  type RuleSummary,
  inheritedRuleGroup,
  rulesDeciding,
  scopedRuleSummary
} from "./ruleGroups";
import type { UseRuleListResult } from "./useRuleList";

function ruleStatus({ status, hint }: RuleSummary) {
  if (!hint) return status;
  return (
    <Tooltip label={hint}>
      <span tabIndex={0} aria-description={hint}>
        {status}
      </span>
    </Tooltip>
  );
}

const ruleRow: RuleRowChassis = ({ icon, title, state, detail, end, onContextMenu }) => (
  <ListRow
    lead={icon}
    label={title}
    detail={detail}
    wrap
    meta={
      <Text as="span" size="label" tone="ink">
        {state}
      </Text>
    }
    end={end}
    onContextMenu={onContextMenu}
  />
);

export function ScopedRules({
  list,
  rules,
  mutable,
  mode,
  spaceNames
}: {
  list: Extract<PermissionRuleList, { kind: "space" | "automation" }>;
  rules: UseRuleListResult;
  mutable: boolean;
  mode: ChatApprovalMode | undefined;
  spaceNames?: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const all = rules.rules ?? [];
  const inherited = rules.scoped?.inherited ?? [];
  const group = inheritedRuleGroup(inherited, spaceNames);
  const space = list.kind === "space";
  const scope = rules.scoped;
  const summary = (rule: PermissionRuleItem): RuleSummary => {
    if (rules.refreshing) return { status: "Checking…", detail: undefined };
    if (!scope || rules.readFailed) return { status: "Unavailable", detail: undefined };
    return scopedRuleSummary({ rule, scope, mode, spaceNames, sharedOrigin: group.sharedOrigin });
  };
  const ordered = RULE_DECISIONS.flatMap((decision) => rulesDeciding(all, decision));
  const rows = ordered.map((rule) => {
    const outcome = summary(rule);
    return (
      <PermissionRuleRow
        key={rule.id}
        rule={rule}
        state={ruleStatus(outcome)}
        detail={outcome.detail}
        busy={rules.busy(rule) || !mutable}
        chassis={ruleRow}
        onDecide={(next) => {
          if (mutable) rules.decide(rule, next);
        }}
        onRemove={() => {
          if (mutable) rules.remove(rule);
        }}
        onSaved={mutable ? rules.saved : undefined}
      />
    );
  });
  return (
    <Stack gap="sm">
      {space && mode && (rows.length > 0 || inherited.length > 0) && (
        <Text size="meta" tone="muted">
          Chats default to {approvalModeOf(mode).label}
        </Text>
      )}
      {rows.length > 0 &&
        (space ? (
          <SpaceListCard label="Space rules">{rows}</SpaceListCard>
        ) : (
          <Card kind="rows">{rows}</Card>
        ))}
      {rules.readFailed && (
        <InlineError onRetry={() => void rules.refresh()}>Couldn’t read the rules.</InlineError>
      )}
      {rules.failed && <InlineError>Couldn’t change the rule. Try again.</InlineError>}
      {!rules.readFailed && rules.rules !== undefined && rows.length === 0 && (
        <EmptyLine>{space ? "No Space rules" : "No Automation rules"}</EmptyLine>
      )}
      {mutable && (
        <AddRule
          list={list}
          rules={all}
          align="start"
          trigger={({ open, expanded, disabled }) => (
            <Button
              size="sm"
              variant="ghost"
              textRole="add"
              leadingIcon={<Plus size={ICON.SM} aria-hidden />}
              aria-haspopup="menu"
              aria-expanded={expanded}
              disabled={
                disabled || rules.refreshing || rules.readFailed || rules.rules === undefined
              }
              onClick={open}
            >
              Add rule
            </Button>
          )}
          onSaved={rules.saved}
        />
      )}
      {inherited.length > 0 && (
        <Section label={group.label} fold={{ defaultOpen: false }}>
          <Card kind="rows">
            {RULE_DECISIONS.flatMap((decision) => rulesDeciding(inherited, decision)).map(
              (rule) => {
                const outcome = summary(rule);
                return (
                  <ListRow
                    key={rule.id}
                    label={ruleText(ruleSentence(rule.subject))}
                    wrap
                    detail={outcome.detail}
                    meta={
                      <Text as="span" size="label" tone="ink">
                        {ruleStatus(outcome)}
                      </Text>
                    }
                  />
                );
              }
            )}
          </Card>
        </Section>
      )}
    </Stack>
  );
}
