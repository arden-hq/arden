import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { fetchAutomations } from "@/actions/automations";
import { openRunApprovalAt } from "@/actions/run-approvals";
import type { Automation } from "@/api/types";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";

const RESOLVED = "resolved";

export function AutomationApprovalCallout({
  pending
}: {
  pending: Extract<Automation["pending_approvals"], { readonly kind: "pending" }>;
}): React.JSX.Element {
  return (
    <Callout
      tone="warn"
      title="Approval waiting"
      action={
        <Button
          variant="quiet"
          size="sm"
          onClick={() => {
            void openRunApprovalAt(pending.first)
              .then((result) => {
                if (result === RESOLVED) void fetchAutomations();
              })
              .catch((error: unknown) =>
                showNotice({
                  title: "Couldn’t open approval",
                  detail: reportActionFailure("open approval", error),
                  status: { word: "failed", tone: "danger" }
                })
              );
          }}
        >
          Open in chat
        </Button>
      }
    >
      {pending.count === 1 ? "1 approval waiting." : `${pending.count} approvals waiting.`}
    </Callout>
  );
}
