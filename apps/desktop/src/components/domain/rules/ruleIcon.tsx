import type { LockedCategory, PermissionRuleItem } from "@arden-hq/protocol/permissions";
import {
  DollarSign,
  Folder,
  Globe,
  Key01,
  Plug,
  Terminal,
  Text,
  Trash2,
  type ArdenIcon
} from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export type RuleKind = PermissionRuleItem["subject"]["kind"];

export const RULE_ICON: Record<RuleKind, ArdenIcon> = {
  words: Text,
  site: Globe,
  tool: Plug,
  connector: Plug,
  command: Terminal,
  host_commands: Terminal,
  path: Folder,
  vault_key: Key01
};

export const LOCKED_ICON: Record<LockedCategory, ArdenIcon> = {
  move_money: DollarSign,
  passwords: Key01,
  delete_account: Trash2
};

export function RuleIcon({ icon: Icon }: { icon: ArdenIcon }): React.JSX.Element {
  return <Icon size={ICON.SM} aria-hidden />;
}
