import type { Automation } from "@/api/types";
import { navigateToAutomations } from "@/actions/navigation";
import { Zap } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { activatesRow } from "@/lib/dom/rowButton";
import { outcomeLabel } from "@/domain/automation/automationOutcome";
import { RailRow } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";

export function AutomationUpdates({
  rows
}: {
  readonly rows: readonly Automation[];
}): React.JSX.Element {
  return (
    <RailList>
      {rows.map((automation) => {
        const name = automation.name?.trim() || "Untitled";
        const line = outcomeLabel(automation);
        return (
          <RailRow
            density="detail"
            as="div"
            key={automation.task_id}
            role="button"
            tabIndex={0}
            className="sidebar-update"
            title={`${name}: ${inlineLabel(line)}`}
            onClick={() => void navigateToAutomations(automation.task_id)}
            onKeyDown={(event) => {
              if (!activatesRow(event)) return;
              event.preventDefault();
              void navigateToAutomations(automation.task_id);
            }}
            mark={<Zap size={ICON.SM} />}
            markData={{ "data-state": "ask" }}
            label={name}
            detail={<InlineMarkup text={line} />}
            detailTone="need"
            trailing={<span />}
          />
        );
      })}
    </RailList>
  );
}
