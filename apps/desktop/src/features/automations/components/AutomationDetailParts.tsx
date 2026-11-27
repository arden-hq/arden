import type { ReactNode } from "react";
import { Check, History, Play, Stop } from "@/components/icons";
import { MotionMark } from "@/components/ui/MotionMark";
import { ICON } from "@/lib/theme/icons";
import type { AutomationHistory } from "@arden-hq/protocol/automations";
import { SetupMenuRow } from "./AutomationSetupRows";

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
      set={value !== "fresh"}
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
    case "running":
      return <MotionMark motion="fill" size={ICON.SM} />;
    case "completed":
      return <Check size={ICON.SM} />;
    case "idle":
      return <Play size={ICON.SM} />;
  }
}

type RunButtonGlyphState = "completed" | "running" | "idle";
