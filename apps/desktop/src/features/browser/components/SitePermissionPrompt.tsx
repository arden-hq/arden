import { useState, type RefObject } from "react";
import { Shield } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { browserBridge } from "@/lib/desktop/bridge";
import { ICON } from "@/lib/theme/icons";
import { listWords } from "@arden-hq/std/count";
import { APPROVAL_DECISION } from "@/actions/approvals";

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
  const [answeredRef, setAnsweredRef] = useState<string | null>(null);
  const [failedRef, setFailedRef] = useState<string | null>(null);
  const requestRef = request?.request_ref ?? null;
  const open =
    !hidden && requestRef !== null && requestRef !== closedRef && requestRef !== answeredRef;
  const dismissedPending =
    !hidden && requestRef !== null && requestRef === closedRef && requestRef !== answeredRef;
  const failed = requestRef !== null && failedRef === requestRef;

  const answer = (choice: Answer) => {
    if (request === null) return;
    const targetRef = request.request_ref;
    setFailedRef((prev) => (prev === targetRef ? null : prev));
    setAnsweredRef(targetRef);
    void browserBridge()
      .answerPermission(tab.tab_ref, {
        request_ref: targetRef,
        origin: request.origin,
        permissions: request.permissions,
        answer: choice
      })
      .catch(() => {
        setAnsweredRef((prev) => (prev === targetRef ? null : prev));
        setFailedRef(targetRef);
      });
  };

  return (
    <>
      {dismissedPending && request !== null && (
        <Button
          iconOnly
          size="2xs"
          iconTone="faint"
          title={`${siteName(request.origin)} wants your ${listWords(request.permissions)}`}
          onClick={() => setClosedRef(null)}
        >
          <Shield aria-hidden size={ICON.XS} />
        </Button>
      )}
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
            <p className="text-fixed-label leading-[calc(1.25/0.875)] text-ink">
              {siteName(request.origin)} wants your {listWords(request.permissions)}
            </p>
            {failed && (
              <p className="mt-1 text-fixed-metadata text-bad">
                Couldn’t save that choice. Try again.
              </p>
            )}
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
    </>
  );
}
