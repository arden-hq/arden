import { useState, type RefObject } from "react";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { browserBridge } from "@/lib/desktop/bridge";
import { listWords } from "@arden-hq/std/count";
import { BROWSER_TAB_OWNERSHIP } from "@/lib/desktop/bridgeValues";
import { APPROVAL_DECISION } from "@/domain/approval/approvalDecision";

type Answer = "once" | "always" | "deny";

function siteName(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin;
}

export function SitePermissionPrompt({
  tab,
  anchor,
  hidden
}: {
  tab: BrowserTab;
  anchor: RefObject<HTMLElement | null>;
  hidden: boolean;
}): React.JSX.Element {
  const request = tab.ownership === BROWSER_TAB_OWNERSHIP.user ? tab.permission_request : null;
  const [closedRef, setClosedRef] = useState<string | null>(null);
  const open = !hidden && request !== null && request.request_ref !== closedRef;

  const answer = (choice: Answer) => {
    if (request === null) return;
    setClosedRef(request.request_ref);
    void browserBridge()
      .answerPermission(tab.tab_ref, {
        request_ref: request.request_ref,
        origin: request.origin,
        permissions: request.permissions,
        answer: choice
      })
      .catch(() => undefined);
  };

  return (
    <AnchoredPopover
      open={open}
      onClose={() => setClosedRef(request?.request_ref ?? null)}
      anchor={anchor}
      align="start"
      focusOnOpen={false}
      dialog
      size="md"
      ariaLabel="Site permission"
    >
      {request !== null && (
        <>
          <p className="text-sm text-ink">
            {siteName(request.origin)} wants your {listWords(request.permissions)}
          </p>
          <ApprovalDecisionRow
            browserPermission={{
              requestRef: request.request_ref,
              origin: request.origin,
              permissions: request.permissions
            }}
            onDecision={(decision) => {
              if (decision === APPROVAL_DECISION.approve) answer("once");
              if (decision === APPROVAL_DECISION.alwaysAllow) answer("always");
              if (decision === APPROVAL_DECISION.reject) answer("deny");
            }}
          />
        </>
      )}
    </AnchoredPopover>
  );
}
