import { useRef, useState, type MouseEvent } from "react";
import { AUTOMATION_QUESTIONS } from "@/actions/automationMenu";
import { askArden } from "@/actions/navigation";
import type { Automation } from "@/api/types";
import {
  Activity01,
  AiMagic,
  Check,
  History,
  MessageCircle,
  MoreHorizontal,
  Play,
  Stop,
  type ArdenIcon
} from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { DynamicIconSwap } from "@/components/ui/IconSwap";
import { MenuItem } from "@/components/ui/MenuItem";
import { MotionMark } from "@/components/ui/MotionMark";
import type { AutomationQuestion } from "@/domain/work/askArden";
import { ICON } from "@/lib/theme/icons";

const ICONS: Record<AutomationQuestion, ArdenIcon> = {
  status: Activity01,
  runs: History,
  improvements: AiMagic
};
const QUESTIONS = AUTOMATION_QUESTIONS.map((e) => ({ ...e, icon: ICONS[e.question] }));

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
  runVisualState: "completed" | "running" | "idle";
  runLabel: string;
  onRunOrStop: () => void;
}): React.JSX.Element {
  const [askOpen, setAskOpen] = useState(false);
  const askAnchor = useRef<HTMLButtonElement>(null);

  return (
    <>
      {automation?.automation_ref && (
        <>
          <Button
            iconOnly
            ref={askAnchor}
            title="Ask Arden"
            disabled={busy}
            active={askOpen}
            aria-haspopup="menu"
            aria-expanded={askOpen}
            onClick={() => setAskOpen((v) => !v)}
          >
            <MessageCircle size={ICON.SM} aria-hidden="true" />
          </Button>
          <AnchoredPopover
            open={askOpen}
            onClose={() => setAskOpen(false)}
            anchor={askAnchor}
            variant="menu"
            align="end"
            ariaLabel="Ask Arden about this automation"
            menuSize="min"
          >
            {QUESTIONS.map(({ question, label, icon: QIcon }) => (
              <MenuItem
                key={question}
                leading={<QIcon size={ICON.SM} aria-hidden="true" />}
                disabled={busy}
                onClick={() => {
                  setAskOpen(false);
                  void askArden({
                    kind: "automation",
                    automationRef: automation.automation_ref,
                    name: automation.name,
                    question
                  });
                }}
              >
                {label}
              </MenuItem>
            ))}
          </AnchoredPopover>
        </>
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
        steady="compact"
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
            {(() => {
              if (stopGlyph) return <Stop size={ICON.SM} />;
              if (runVisualState === "running") return <MotionMark motion="fill" size={ICON.SM} />;
              if (runVisualState === "completed") return <Check size={ICON.SM} />;
              return <Play size={ICON.SM} />;
            })()}
          </DynamicIconSwap>
          <BlurSwap swapKey={runLabel}>{runLabel}</BlurSwap>
        </Button>
      )}
    </>
  );
}
