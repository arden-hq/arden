import { useState, type MouseEvent, type ReactNode } from "react";
import {
  RULE_DECISION_WORD,
  type LockedCategory,
  type PermissionRuleDecision,
  type PermissionRuleItem
} from "@arden-hq/protocol/permissions";
import {
  DollarSign,
  Folder,
  Globe,
  Key01,
  Lock,
  MoreHorizontal,
  Plug,
  Terminal,
  Text,
  Trash2,
  type ArdenIcon
} from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import type { LineEnd } from "@/components/ui/lineEnd";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import {
  RULE_SENTENCE,
  ruleDecisions,
  ruleSentence,
  ruleText,
  type RuleSentence
} from "@/domain/approval/ruleSentence";
import { SEPARATOR, type MenuEntry } from "@/lib/menu/model";
import { ICON } from "@/lib/theme/icons";
import { WordsRuleDialog } from "./WordsRuleDialog";

export const RULE_ICON: Record<PermissionRuleItem["subject"]["kind"], ArdenIcon> = {
  words: Text,
  site: Globe,
  tool: Plug,
  connector: Plug,
  command: Terminal,
  host_commands: Terminal,
  path: Folder,
  vault_key: Key01
};

const LOCKED_ICON: Record<LockedCategory, ArdenIcon> = {
  move_money: DollarSign,
  passwords: Key01,
  delete_account: Trash2
};

function RuleIcon({ icon: Icon }: { icon: ArdenIcon }) {
  return <Icon size={ICON.SM} aria-hidden />;
}

interface RuleRowParts {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly state: ReactNode | undefined;
  readonly detail: string | undefined;
  readonly end: LineEnd;
  readonly onContextMenu: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}

export type RuleRowChassis = (parts: RuleRowParts) => ReactNode;

export function PermissionRuleRow({
  rule,
  state,
  busy,
  chassis,
  detail,
  onDecide,
  onRemove,
  onSaved
}: {
  rule: PermissionRuleItem;
  onSaved?: ((rules: PermissionRuleItem[]) => void) | undefined;
  state: ReactNode;
  busy: boolean;
  chassis: RuleRowChassis;
  detail?: string | undefined;
  onDecide: (decision: PermissionRuleDecision) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [editing, setEditing] = useState(false);
  const sentence = ruleSentence(rule.subject);
  const text = ruleText(sentence);
  const choices: MenuEntry[] = ruleDecisions(rule.subject).map((decision) => ({
    id: decision,
    label: RULE_DECISION_WORD[decision],
    checked: decision === rule.decision,
    run: () => {
      if (decision !== rule.decision) onDecide(decision);
    }
  }));
  const remove: MenuEntry = {
    id: "remove",
    label: "Remove rule",
    tone: "danger",
    run: onRemove
  };
  const words = rule.subject.kind === "words" ? rule.subject.text : undefined;
  const edit: MenuEntry[] =
    words !== undefined && onSaved !== undefined
      ? [{ id: "edit", label: "Edit words…", run: () => setEditing(true) }]
      : [];
  const context = {
    automation: "This Automation",
    space: "This Space",
    global: "Global rule",
    system: "Arden’s own jobs"
  }[rule.list.kind];
  const caption =
    words === undefined && choices.length === 1
      ? `${context} (${RULE_DECISION_WORD[rule.decision]})`
      : context;
  const entries: MenuEntry[] = [
    { id: "scope", type: "heading", label: caption },
    ...(words === undefined && choices.length > 1 ? [...choices, SEPARATOR] : edit),
    remove
  ];
  return (
    <>
      {chassis({
        icon: <RuleIcon icon={RULE_ICON[rule.subject.kind]} />,
        title: words ?? <RuleWords sentence={sentence} />,
        detail,
        state,
        onContextMenu: busy
          ? undefined
          : (event) => {
              event.preventDefault();
              setMenu({
                x: event.clientX,
                y: event.clientY,
                trigger: event.currentTarget,
                source: "pointer"
              });
            },
        end: {
          kind: "icon",
          node: (
            <Button
              iconOnly
              iconTone="muted"
              size="sm"
              aria-label={`More for ${text}`}
              tooltip="More"
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              disabled={busy}
              onClick={(event) => setMenu(menuUnder(event, "end"))}
            >
              <MoreHorizontal size={ICON.SM} />
            </Button>
          )
        }
      })}
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel={`Actions for ${text}`}
        entries={menu === null ? [] : entries}
      />
      {editing && words !== undefined && onSaved !== undefined && (
        <WordsRuleDialog
          open
          list={rule.list}
          initial={words}
          decision={rule.decision}
          replaces={rule.id}
          onClose={() => setEditing(false)}
          onSaved={onSaved}
        />
      )}
    </>
  );
}

export function LockedRuleRow({
  category,
  title,
  chassis
}: {
  category: LockedCategory;
  title: string;
  chassis: RuleRowChassis;
}): React.ReactNode {
  return chassis({
    icon: <RuleIcon icon={LOCKED_ICON[category]} />,
    title,
    state: undefined,
    detail: undefined,
    onContextMenu: undefined,
    end: {
      kind: "icon",
      node: (
        <span
          className="text-muted"
          data-control-placeholder="icon"
          role="img"
          aria-label="Always asks"
        >
          <Lock size={ICON.SM} />
        </span>
      )
    }
  });
}

function RuleWords({ sentence }: { sentence: RuleSentence }): ReactNode {
  if (sentence.kind === RULE_SENTENCE.plain) return sentence.text;
  return (
    <>
      {sentence.before}
      <code className="py-[0.125em] px-[0.3em] rounded-mark bg-code-bg font-mono text-[length:var(--code-inline-size)] font-normal leading-none">
        {sentence.code}
      </code>
      {sentence.after}
    </>
  );
}
