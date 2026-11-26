import { NoticeSlot } from "@/components/layout/NoticeSlot";
import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import type { GoogleGrant } from "@arden-hq/protocol/google";
import { googleConsent, useGoogleConsent } from "@/stores/googleConsent";
import { googleConsentKey, GOOGLE_CONSENT_STATE_KIND } from "@/domain/approval/googleConsent";
import { readMailApproval } from "@/domain/approval/approvalMail";
import { mailDraftAccount } from "@/domain/approval/mailDraft";
import { InlineError } from "@/components/ui/InlineError";

const GRANT_LABELS: Record<GoogleGrant, string> = {
  gmail_drafts: "Save Gmail drafts",
  gmail_modify: "Update Gmail messages",
  calendar_list: "Read the calendar list",
  calendar_freebusy: "Check calendar availability",
  drive_read: "Read Drive files",
  drive_manage: "Manage Drive file access"
};

export function GooglePermissionIssues({
  approvals,
  mutable = true
}: {
  approvals: ReadonlyArray<{
    toolName: string;
    presentation?: ApprovalPresentation | null | undefined;
  }>;
  mutable?: boolean;
}): React.JSX.Element {
  const states = useGoogleConsent();
  const affected = new Map<string, number>();
  for (const approval of approvals) {
    const needs = [];
    if (approval.presentation?.needs_grant) needs.push(approval.presentation.needs_grant);
    const mail = readMailApproval(approval.toolName, approval.presentation ?? undefined);
    const account = mail?.edit ? mailDraftAccount(approval.toolName, mail.edit) : null;
    if (account) needs.push({ account, grant: "gmail_drafts" as const });
    for (const key of new Set(needs.map(googleConsentKey))) {
      affected.set(key, (affected.get(key) ?? 0) + 1);
    }
  }
  return (
    <>
      {Array.from(affected, ([key, count]) => {
        const state = states.get(key);
        if (!state) return null;
        return (
          <NoticeSlot key={key} kind="permission-list">
            <InlineError
              tone={state.kind === GOOGLE_CONSENT_STATE_KIND.waiting ? "muted" : "bad"}
              {...(state.kind === GOOGLE_CONSENT_STATE_KIND.failed && mutable
                ? {
                    onRetry: () => {
                      void googleConsent()
                        .request(state.need)
                        .catch(() => undefined);
                    }
                  }
                : {})}
            >
              {GRANT_LABELS[state.need.grant]} for {state.need.account}.{" "}
              {state.kind === GOOGLE_CONSENT_STATE_KIND.waiting
                ? "Complete the permission request in your browser."
                : state.issue.message}{" "}
              {count === 1 ? "1 approval remains pending." : `${count} approvals remain pending.`}
            </InlineError>
          </NoticeSlot>
        );
      })}
    </>
  );
}
