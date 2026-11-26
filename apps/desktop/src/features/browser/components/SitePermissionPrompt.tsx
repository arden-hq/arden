import { useState, type RefObject } from "react";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { browserBridge } from "@/lib/desktop/bridge";
import { listWords } from "@arden-hq/std/count";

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
  const request = tab.ownership === "user" ? tab.permission_request : null;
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
      role="dialog"
      size="md"
      ariaLabel="Site permission"
    >
      {request !== null && (
        <>
          <p className="m-0 text-sm text-ink">
            {siteName(request.origin)} wants your {listWords(request.permissions)}
          </p>
          <ApprovalDecisionRow
            browserPermission={{
              requestRef: request.request_ref,
              origin: request.origin,
              permissions: request.permissions
            }}
            onDecision={(decision) => {
              if (decision === "approve") answer("once");
              if (decision === "always_allow") answer("always");
              if (decision === "reject") answer("deny");
            }}
          />
        </>
      )}
    </AnchoredPopover>
  );
}
