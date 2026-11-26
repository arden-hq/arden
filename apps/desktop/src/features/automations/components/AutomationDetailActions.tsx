import type { MouseEvent } from "react";
import { MoreHorizontal } from "@/components/icons";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { DynamicIconSwap } from "@/components/ui/IconSwap";
import { ICON } from "@/lib/theme/icons";
import { AskAutomationMenu } from "@/features/automations/components/AskAutomationMenu";
import { RunButtonGlyph } from "@/features/automations/components/AutomationDetailParts";
import type { Automation } from "@/api/types";

type RunGlyphState = React.ComponentProps<typeof RunButtonGlyph>["state"];

export function AutomationDetailActions({
  automation,
  busy,
  moreOpen,
  onMore,
  pauseLabel,
  pauseDisabled,
  onToggle,
  showRun,
  runPrimary,
  runDisabled,
  stopGlyph,
  runVisualState,
  runLabel,
  onRunOrStop
}: {
  automation: Automation | null;
  busy: boolean;
  moreOpen: boolean;
  onMore: (event: MouseEvent<HTMLButtonElement>) => void;
  pauseLabel: string;
  pauseDisabled: boolean;
  onToggle: () => void;
  showRun: boolean;
  runPrimary: boolean;
  runDisabled: boolean;
  stopGlyph: boolean;
  runVisualState: RunGlyphState;
  runLabel: string;
  onRunOrStop: () => void;
}): React.JSX.Element {
  return (
    <>
      {automation?.automation_ref && (
        <AskAutomationMenu
          scope="single"
          automationRef={automation.automation_ref}
          name={automation.name}
          disabled={busy}
        />
      )}
      <Button
        iconOnly
        active={moreOpen}
        aria-label="More automation actions"
        title="More"
        onClick={onMore}
      >
        <MoreHorizontal size={ICON.MD} />
      </Button>
      <Button
        size="md"
        className="automation-detail__pause"
        onClick={onToggle}
        disabled={pauseDisabled}
        aria-describedby="automation-timing-status"
      >
        <BlurSwap swapKey={pauseLabel}>{pauseLabel}</BlurSwap>
      </Button>
      {showRun && (
        <Button
          variant={runPrimary ? "primary" : "secondary"}
          size="md"
          disabled={runDisabled}
          onClick={onRunOrStop}
        >
          <DynamicIconSwap swapKey={stopGlyph ? "stop" : runVisualState}>
            <RunButtonGlyph stop={stopGlyph} state={runVisualState} />
          </DynamicIconSwap>
          <BlurSwap swapKey={runLabel}>{runLabel}</BlurSwap>
        </Button>
      )}
    </>
  );
}
