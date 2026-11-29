import { useState, type FormEvent } from "react";
import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { APPROVAL_DECISION } from "@/actions/approvals";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { CardHead } from "@/components/ui/CardParts";
import { Input } from "@/components/ui/Input";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { useMutationState } from "@/hooks/useMutationState";
import { browserBridge } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";
import { dismissApprovalOutcome, type ApprovalDismiss } from "./chatApprovals";

type SiteSecretDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.siteSecret }
>;

export function SiteSecretCard({
  approval,
  secret,
  live,
  onDismissWith
}: {
  approval: ApprovalState;
  secret: SiteSecretDetail;
  live: boolean;
  onDismissWith: ApprovalDismiss;
}): React.JSX.Element {
  const [value, setValue] = useState("");
  const [userName, setUserName] = useState("");
  const { busy, error, run } = useMutationState();
  const [dismissing, setDismissing] = useState(false);
  const saving = busy || dismissing;
  const tabIndex = live ? 0 : -1;

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (value.length === 0 || saving) return;
    const saved = await run(async () => {
      await browserBridge().saveSiteSecret({
        origin: secret.origin,
        name: secret.name,
        value,
        ...(userName.trim() === "" ? {} : { userName: userName.trim() })
      });
    });
    if (!saved) return;
    setDismissing(true);
    setValue("");
    setUserName("");
    dismissApprovalOutcome(approval, true, onDismissWith);
  };

  return (
    <form className="site-secret-card" onSubmit={(event) => void save(event)} autoComplete="off">
      <div className="approval-card__heading">
        <CardHead
          title={
            <h3 className="chat-card-title text-ink">
              {approval.presentation?.title ?? `Sign in to ${secret.host}`}
            </h3>
          }
        />
      </div>
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live || saving}
        allowDisabled={value.length === 0}
        context={
          <ApprovalSections kind="secret">
            {secret.purpose && (
              <p className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
                {secret.purpose}
              </p>
            )}
            {secret.origin !== `https://${secret.host}` && (
              <div
                className="text-fixed-metadata leading-[calc(1/0.75)] text-muted font-mono truncate"
                title={secret.origin}
              >
                {secret.origin}
              </div>
            )}
            <p className="text-fixed-metadata leading-[calc(1/0.75)] text-muted">
              Arden types it only on this site and never shows it to the agent.
            </p>
            <div className="approval-secret-field">
              <Input
                size="sm"
                autoFocus={live}
                tabIndex={tabIndex}
                aria-label={`User name for ${secret.host}`}
                placeholder="User name"
                autoComplete="off"
                spellCheck={false}
                value={userName}
                disabled={saving}
                onChange={(event) => setUserName(event.target.value)}
              />
            </div>
            <div className="approval-secret-field">
              <Input
                type="password"
                size="sm"
                tabIndex={tabIndex}
                aria-label={`Password for ${secret.host}`}
                placeholder="Password"
                autoComplete="off"
                spellCheck={false}
                value={value}
                disabled={saving}
                error={error !== null ? SAVE_FAILED : undefined}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
          </ApprovalSections>
        }
        onDecision={(decision) => {
          if (decision === APPROVAL_DECISION.approve) void save();
          else if (decision === APPROVAL_DECISION.reject)
            dismissApprovalOutcome(approval, false, onDismissWith);
        }}
      />
    </form>
  );
}
