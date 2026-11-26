import { useSpaceMutable } from "./SpaceMutationContext";
import { AddRule } from "@/components/domain/rules/AddRule";
import {
  PermissionRuleRow,
  type RuleRowChassis
} from "@/components/domain/rules/PermissionRuleRow";
import { RULE_DECISIONS, rulesDeciding, ruleState } from "@/components/domain/rules/ruleGroups";
import { Button } from "@/components/ui/Button";
import { PanelRow } from "@/components/ui/PanelRows";
import { SurfaceBody } from "@/components/layout/Layout";
import { useSpaceRules } from "./useSpaceLinks";
import { Plus } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";

import "@/features/spaces/space.css";

export function SpaceRules({ spaceKey }: { spaceKey: string }): React.JSX.Element {
  const mutable = useSpaceMutable();
  const { mode } = useDefaultApprovalMode();
  const rules = useSpaceRules(spaceKey);
  const all = rules.rules ?? [];
  return (
    <SurfaceBody
      kind="list"
      label="Space rules"
      rows={RULE_DECISIONS.flatMap((decision) => rulesDeciding(all, decision)).map((rule) => (
        <li key={rule.id}>
          <PermissionRuleRow
            rule={rule}
            state={mode === undefined ? undefined : ruleState(rule, mode)}
            busy={rules.busy(rule) || !mutable}
            chassis={ruleRow}
            trigger="value"
            onDecide={(next) => rules.decide(rule, next)}
            onRemove={() => rules.remove(rule)}
            onSaved={rules.saved}
          />
        </li>
      ))}
      end={
        <>
          {rules.readFailed && (
            <li>
              <PanelRow
                quiet
                label="Couldn’t read the rules."
                end={{
                  kind: "text",
                  node: (
                    <Button size="sm" variant="ghost" onClick={() => void rules.refresh()}>
                      Retry
                    </Button>
                  )
                }}
              />
            </li>
          )}
          {rules.failed && (
            <li>
              <PanelRow quiet label="Couldn’t change the rule. Try again." />
            </li>
          )}
          <li>
            <AddRule
              list={{ kind: "space", space_id: spaceKey }}
              rules={all}
              align="start"
              trigger={({ open, expanded, disabled }) => (
                <PanelRow
                  as="button"
                  quiet
                  lead={<Plus size={ICON.SM} aria-hidden />}
                  label="Add rule"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  disabled={disabled || !mutable}
                  onClick={open}
                />
              )}
              onSaved={rules.saved}
            />
          </li>
        </>
      }
    />
  );
}

const ruleRow: RuleRowChassis = ({ icon, title, state, end, onContextMenu }) => (
  <PanelRow lead={icon} label={title} meta={state} end={end} onContextMenu={onContextMenu} />
);
