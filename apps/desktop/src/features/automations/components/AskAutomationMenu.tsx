import { useRef, useState } from "react";
import { askArden } from "@/actions/navigation";
import { AUTOMATION_QUESTIONS } from "@/actions/automationMenu";
import { Activity01, AiMagic, History, MessageCircle, type ArdenIcon } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { MenuItem } from "@/components/ui/MenuItem";
import type { AutomationQuestion } from "@/domain/work/askArden";
import { ICON } from "@/lib/theme/icons";

const ICONS: Record<AutomationQuestion, ArdenIcon> = {
  status: Activity01,
  runs: History,
  improvements: AiMagic
};
const QUESTIONS = AUTOMATION_QUESTIONS.map((entry) => ({ ...entry, icon: ICONS[entry.question] }));

type AskAutomationMenuProps = { disabled: boolean } & (
  | { scope: "all" }
  | { scope: "single"; automationRef: string; name: string }
);

export function AskAutomationMenu(props: AskAutomationMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        iconOnly
        ref={anchor}
        title={props.scope === "all" ? "Ask Arden about all automations" : "Ask Arden"}
        disabled={props.disabled}
        active={open}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <MessageCircle size={ICON.SM} aria-hidden="true" />
      </Button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        variant="menu"
        align="end"
        ariaLabel={
          props.scope === "all"
            ? "Ask Arden about all automations"
            : "Ask Arden about this automation"
        }
        className="automation-detail__more-menu"
      >
        {QUESTIONS.map(({ question, label, icon: QuestionIcon }) => (
          <MenuItem
            key={question}
            leading={<QuestionIcon size={ICON.SM} aria-hidden="true" />}
            role="menuitem"
            disabled={props.disabled}
            onClick={() => {
              setOpen(false);
              void askArden(
                props.scope === "all"
                  ? { kind: "automations", question }
                  : {
                      kind: "automation",
                      automationRef: props.automationRef,
                      name: props.name,
                      question
                    }
              );
            }}
          >
            {props.scope === "all" && question === "status" ? "Review all automations" : label}
          </MenuItem>
        ))}
      </AnchoredPopover>
    </>
  );
}
