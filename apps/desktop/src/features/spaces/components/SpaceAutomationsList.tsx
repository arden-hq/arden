import { useMemo } from "react";
import { AUTOMATION_CHAT_CHOICE } from "@arden-hq/protocol/automations";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { SPACE_CONVERSATION, type SpaceDetail } from "@arden-hq/protocol/spaces";
import { navigateToAutomations } from "@/actions/navigation";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { PanelRow } from "@/components/ui/PanelRows";
import { SurfaceBody } from "@/components/layout/Layout";
import { Zap } from "@/components/icons";
import { outcomeLabel } from "@/domain/automation/automationOutcome";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { useAutomations } from "@/stores/server-lists";

export function SpaceAutomationsList({
  detail,
  onClose
}: {
  detail: SpaceDetail;
  onClose: () => void;
}): React.JSX.Element {
  const automations = useAutomations();
  const sessions = useStore((state) => state.sessions);
  const rows = useMemo(() => {
    const inSpace = new Set([
      ...(detail.conversation.kind === SPACE_CONVERSATION.opened
        ? [detail.conversation.session_id]
        : []),
      ...sessions.filter((row) => spaceIdOf(row.space) === detail.key).map((row) => row.session_id)
    ]);
    return (automations ?? []).filter(
      (automation) =>
        (automation.chat.kind === AUTOMATION_CHAT_CHOICE.own ||
          automation.chat.kind === AUTOMATION_CHAT_CHOICE.yours) &&
        inSpace.has(automation.chat.session_id)
    );
  }, [automations, sessions, detail]);
  return (
    <SurfaceBody
      kind="list"
      label="Automations"
      rows={rows.map((automation) => (
        <li key={automation.task_id}>
          <PanelRow
            as="button"
            lead={<Zap size={ICON.XS} aria-hidden className="text-muted" />}
            label={automation.name.trim() || "Untitled"}
            detail={<InlineMarkup text={outcomeLabel(automation)} />}
            onClick={() => {
              onClose();
              void navigateToAutomations(automation.task_id);
            }}
          />
        </li>
      ))}
      end={
        rows.length === 0 && (
          <li>
            <EmptyLine>No automations in this Space</EmptyLine>
          </li>
        )
      }
    />
  );
}
