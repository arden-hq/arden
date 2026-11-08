import { SettingsRows } from "@/components/layout/SettingsRows";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type {
  LockedCategory,
  PermissionRuleDecision,
  PermissionRuleItem
} from "@arden-hq/protocol/permissions";
import { LOCKED_CATEGORIES, RULE_DECISION_WORD } from "@arden-hq/protocol/permissions";
import { listRules } from "@/api/permissions";
import { Plus } from "@/components/icons";
import { AddRule } from "@/components/domain/rules/AddRule";
import {
  LockedRuleRow,
  PermissionRuleRow,
  type RuleRowChassis
} from "@/components/domain/rules/PermissionRuleRow";
import { RULE_DECISIONS, rulesDeciding, ruleState } from "@/components/domain/rules/ruleGroups";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import { Button } from "@/components/ui/Button";
import { createTabs } from "@/components/ui/Tabs";
import { APPROVAL_MODES } from "@/domain/approval/approvalModes";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { ComputerControlSection } from "./ComputerControlSection";
import { CommandSandboxSection } from "./CommandSandboxSection";
import { ImageSitesSection } from "./ImageSitesSection";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSettingRow,
  SettingsSkeleton
} from "./SettingsPage";
import { SiteSecretsSection } from "./SiteSecretsSection";
import { SystemPermissionsSection } from "./SystemPermissionsSection";
import "@/features/settings/settings.css";

const { Tabs, Tab } = createTabs<ChatApprovalMode>();

const LOCKED_TITLE: Record<LockedCategory, string> = {
  move_money: "Move money",
  passwords: "Use your passwords",
  delete_account: "Delete accounts"
};

const SYSTEM_TITLE: Record<PermissionRuleDecision, string> = {
  allow: "Arden’s own jobs do these without asking",
  ask: "Arden’s own jobs ask you first",
  never: "Arden’s own jobs never do these"
};

const settingsRow: RuleRowChassis = ({ icon, title, state, end, onContextMenu }) => (
  <SettingsDataRow
    columns="rule"
    lead={icon}
    title={title}
    cell={state}
    end={end.node}
    endKind={end.kind}
    onContextMenu={onContextMenu}
  />
);

const readRules = (): Promise<PermissionRuleItem[]> => listRules();

export function PermissionsTab() {
  const { mode, setMode } = useDefaultApprovalMode();
  const list = useRuleList("permission-rules", readRules);
  const rules = list.rules;
  const readFailed = list.readFailed;

  const rowsOf = (kind: "global" | "system", decision: PermissionRuleDecision) =>
    rulesDeciding(
      (rules ?? []).filter((rule) => rule.list.kind === kind),
      decision
    );

  const row = (rule: PermissionRuleItem) => (
    <PermissionRuleRow
      key={rule.id}
      rule={rule}
      state={mode === undefined ? undefined : ruleState(rule, mode)}
      busy={list.busy(rule)}
      chassis={settingsRow}
      onDecide={(decision) => list.decide(rule, decision)}
      onRemove={() => list.remove(rule)}
      onSaved={list.saved}
    />
  );

  return (
    <>
      <AddRule
        list={{ kind: "global" }}
        also={{ label: "For Arden’s own jobs", list: { kind: "system" } }}
        rules={rules ?? []}
        align="end"
        trigger={({ open, expanded, disabled }) => (
          <SettingsPageAction>
            <Button
              size="md"
              leadingIcon={Plus}
              aria-haspopup="menu"
              aria-expanded={expanded}
              disabled={disabled}
              onClick={open}
            >
              Add rule
            </Button>
          </SettingsPageAction>
        )}
        onSaved={list.saved}
      />
      <SettingsRows>
        <SettingsSettingRow
          title="When no rule fits"
          control={
            mode === undefined ? null : (
              <Tabs
                variant="segmented"
                size="sm"
                label="When no rule fits"
                value={mode}
                onChange={setMode}
              >
                {APPROVAL_MODES.map((entry) => (
                  <Tab key={entry.key} value={entry.key}>
                    {entry.label}
                  </Tab>
                ))}
              </Tabs>
            )
          }
        />
      </SettingsRows>

      {readFailed && (
        <SettingsError
          title="Couldn’t list the rules"
          message="Arden couldn’t read them just now."
          onRetry={() => void list.refresh()}
        />
      )}
      {list.failed && (
        <SettingsError title="Couldn’t change the rule" message="It is as it was. Try again." />
      )}
      {rules === undefined && !readFailed && (
        <SettingsRows>
          {[0, 1].map((index) => (
            <SettingsDataRow key={index} columns="rule" title={<SettingsSkeleton width={180} />} />
          ))}
        </SettingsRows>
      )}
      {rules !== undefined && rules.length === 0 && <SettingsEmpty title="No rules yet" />}

      {rowsOf("global", "allow").length > 0 && (
        <Section label={RULE_DECISION_WORD.allow}>
          <SettingsRows>{rowsOf("global", "allow").map(row)}</SettingsRows>
        </Section>
      )}
      <Section label={RULE_DECISION_WORD.ask}>
        <SettingsRows>
          {rowsOf("global", "ask").map(row)}
          {LOCKED_CATEGORIES.map((category) => (
            <LockedRuleRow
              key={category}
              category={category}
              title={LOCKED_TITLE[category]}
              chassis={settingsRow}
            />
          ))}
        </SettingsRows>
      </Section>
      {rowsOf("global", "never").length > 0 && (
        <Section label={RULE_DECISION_WORD.never}>
          <SettingsRows>{rowsOf("global", "never").map(row)}</SettingsRows>
        </Section>
      )}

      {RULE_DECISIONS.map((decision) =>
        rowsOf("system", decision).length === 0 ? null : (
          <Section key={decision} label={SYSTEM_TITLE[decision]}>
            <SettingsRows>{rowsOf("system", decision).map(row)}</SettingsRows>
          </Section>
        )
      )}

      <SystemPermissionsSection />
      <ComputerControlSection />
      <CommandSandboxSection />
      <SiteSecretsSection />
      <ImageSitesSection />
    </>
  );
}
