import { useMemo } from "react";
import { automationsRemote } from "@/stores/server-lists";
import { useStore } from "@/stores";
import { InboxUpdates, failuresOf } from "@/features/inbox";
import { AutomationUpdates, automationUpdates } from "@/features/automations";

export function AutomationFailures(): React.JSX.Element | null {
  const automations = automationsRemote.useValue();
  const inbox = useStore((s) => s.inbox.view);
  const failed = useFailedAutomations();
  const rows = useMemo(() => {
    const failuresListed = new Set(
      (inbox?.groups ?? []).flatMap((group) =>
        group.items.flatMap((item) =>
          item.source === "failure" && item.origin.kind === "automation"
            ? [item.origin.automation_task_id]
            : []
        )
      )
    );
    return automationUpdates(automations ?? [], failuresListed);
  }, [automations, inbox]);
  if (failed === 0 && rows.length === 0) return null;
  return (
    <InboxUpdates
      extra={
        rows.length > 0
          ? { title: "Last run failed", rows: <AutomationUpdates rows={rows} /> }
          : undefined
      }
    />
  );
}

function useFailedAutomations(): number {
  const inbox = useStore((s) => s.inbox.view);
  return useMemo(() => (inbox ? failuresOf(inbox).count : 0), [inbox]);
}
