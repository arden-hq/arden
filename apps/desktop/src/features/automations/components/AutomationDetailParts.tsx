import type { ReactNode } from "react";
import { Check, History, Play, Stop } from "@/components/icons";
import { MotionMark } from "@/components/ui/MotionMark";
import { ICON } from "@/lib/theme/icons";
import type { AutomationHistory } from "@arden-hq/protocol/automations";
import { SetupMenuRow } from "./AutomationSetupRows";
import { AUTOMATION_HISTORY } from "@/lib/protocolValues/automations";
import { RUN_BUTTON_LABEL_STATE } from "@/features/automations/components/automationDetailModel";

export function HistoryRow({
  value,
  disabled,
  onChange
}: {
  value: AutomationHistory;
  disabled: boolean;
  onChange: (history: AutomationHistory) => void;
}): ReactNode {
  const choices = [
    { value: "fresh", label: "Starts fresh", hint: "Each run starts with no history" },
    { value: "chat", label: "Reads the chat", hint: "Each run reads the chat first" }
  ] as const;
  const label = choices.find((choice) => choice.value === value)?.label ?? "";
  return (
    <SetupMenuRow
      icon={History}
      label="History"
      value={label}
      title={label}
      set={value !== AUTOMATION_HISTORY.fresh}
      menuLabel="Automation history"
      disabled={disabled}
      entries={choices.map((choice) => ({
        id: choice.value,
        label: choice.label,
        hint: choice.hint,
        checked: value === choice.value,
        run: () => {
          if (value !== choice.value) onChange(choice.value);
        }
      }))}
    />
  );
}

export function RunButtonGlyph({
  stop,
  state
}: {
  stop: boolean;
  state: RunButtonGlyphState;
}): React.JSX.Element {
  if (stop) return <Stop size={ICON.SM} />;
  switch (state) {
    case RUN_BUTTON_LABEL_STATE.running:
      return <MotionMark motion="fill" size={ICON.SM} />;
    case RUN_BUTTON_LABEL_STATE.completed:
      return <Check size={ICON.SM} />;
    case RUN_BUTTON_LABEL_STATE.idle:
      return <Play size={ICON.SM} />;
  }
}

type RunButtonGlyphState = (typeof RUN_BUTTON_LABEL_STATE)[keyof typeof RUN_BUTTON_LABEL_STATE];
