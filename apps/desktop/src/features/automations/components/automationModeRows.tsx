import { Zap } from "@/components/icons";
import { APPROVAL_MODES } from "@/domain/approval/approvalModes";
import { SetupMenuRow } from "@/features/automations/components/AutomationSetupRows";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { ReactNode } from "react";

export function actionModeRow({
  sharedChat,
  value,
  disabled,
  onChange
}: {
  sharedChat: boolean;
  value: ChatApprovalMode;
  disabled: boolean;
  onChange: (mode: ChatApprovalMode) => void;
}): ReactNode {
  const label = actionModeLabel(value);
  return (
    <SetupMenuRow
      icon={Zap}
      label="Action mode"
      value={label}
      title={sharedChat ? `${label}, shared with the chat` : label}
      menuLabel="Automation action mode"
      disabled={disabled}
      entries={APPROVAL_MODES.map((mode) => ({
        id: mode.key,
        label: mode.label,
        hint: mode.detail,
        checked: mode.key === value,
        run: () => {
          if (mode.key !== value) onChange(mode.key);
        }
      }))}
    />
  );
}

export function actionModeLabel(mode: ChatApprovalMode): string {
  return APPROVAL_MODES.find((entry) => entry.key === mode)?.label ?? mode;
}
