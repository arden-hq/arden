import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { useMutationState } from "@/hooks/useMutationState";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { useState, type FormEvent } from "react";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { Input } from "@/components/ui/Input";
import type { ApprovalState } from "@/stores";
import { APPROVAL_DECISION, respondToApproval } from "@/actions/approvals";
import { browserBridge } from "@/lib/desktop/bridge";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";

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
  onDismissWith: (reason: "approve" | "reject", run: () => void | Promise<void>) => void;
}): React.JSX.Element {
  const [value, setValue] = useState("");
  const [userName, setUserName] = useState("");
  const { busy, error, run } = useMutationState();
  const [dismissing, setDismissing] = useState(false);
  const saving = busy || dismissing;
  const failed = error !== null;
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
    onDismissWith("approve", () =>
      respondToApproval(approval.toolId, true, "", "none", approval.runId)
    );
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
        context={
          <ApprovalSections kind="secret">
            {secret.purpose && <p className="text-sm text-muted">{secret.purpose}</p>}
            {secret.origin !== `https://${secret.host}` && (
              <div className="text-xs text-muted font-mono truncate" title={secret.origin}>
                {secret.origin}
              </div>
            )}
            <p className="text-xs text-muted">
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
                error={failed ? SAVE_FAILED : undefined}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
          </ApprovalSections>
        }
        disabled={!live || saving}
        allowDisabled={value.length === 0}
        onDecision={(decision) => {
          if (decision === APPROVAL_DECISION.approve) void save();
          else if (decision === APPROVAL_DECISION.reject)
            onDismissWith("reject", () =>
              respondToApproval(approval.toolId, false, "", "none", approval.runId)
            );
        }}
      />
    </form>
  );
}
