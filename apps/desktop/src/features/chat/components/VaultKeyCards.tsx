import { useState, type FormEvent } from "react";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { Input } from "@/components/ui/Input";
import { useMutationState } from "@/hooks/useMutationState";
import { respondToApproval } from "@/actions/approvals";
import { standingGrantOf } from "@/domain/approval/approvalDecision";
import { keyAddressesSaid, type VaultKeyApproval } from "@/domain/approval/vaultKeyApproval";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";

interface CardProps {
  approval: ApprovalState;
  vaultKey: VaultKeyApproval;
  live: boolean;
  onDismissWith: (reason: "approve" | "reject", run: () => void | Promise<void>) => void;
}

function Title({ approval, fallback }: { approval: ApprovalState; fallback: string }) {
  return (
    <div className="approval-card__heading">
      <CardHead
        title={
          <h3 className="chat-card-title text-ink">{approval.presentation?.title ?? fallback}</h3>
        }
      />
    </div>
  );
}

/** "Use your Todoist key?": where Arden sends it, the agent's reason, Allow once / Always allow / Deny. */
export function KeyUseCard({ approval, vaultKey, live, onDismissWith }: CardProps) {
  return (
    <div className="site-secret-card">
      <Title approval={approval} fallback={`Use your ${vaultKey.name} key?`} />
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live}
        context={
          <ApprovalSections kind="secret">
            <div className="text-sm text-ink">
              {`Arden sends it only to ${keyAddressesSaid(vaultKey)}.`}
            </div>
            {vaultKey.reason && <div className="text-sm text-muted">{vaultKey.reason}</div>}
          </ApprovalSections>
        }
        onDecision={(decision) =>
          onDismissWith(decision === "reject" ? "reject" : "approve", () =>
            respondToApproval(
              approval.toolId,
              decision !== "reject",
              "",
              standingGrantOf(decision),
              approval.runId
            )
          )
        }
      />
    </div>
  );
}

/**
 * "Add a Todoist key": the user pastes the key into a masked field; Arden saves it in the Vault
 * from the renderer's own bridge, and the agent learns only that it was saved.
 */
export function KeyAskCard({ approval, vaultKey, live, onDismissWith }: CardProps) {
  const [value, setValue] = useState("");
  const { busy, error, run } = useMutationState();
  const [dismissing, setDismissing] = useState(false);
  const saving = busy || dismissing;
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (value.trim().length === 0 || saving) return;
    const saved = await run(async () => {
      await vaultBridge().saveKey({
        name: vaultKey.name,
        value: value.trim(),
        addresses: [...vaultKey.addresses],
        onlyNew: true
      });
    });
    if (!saved) return;
    setDismissing(true);
    setValue("");
    onDismissWith("approve", () =>
      respondToApproval(approval.toolId, true, "", "none", approval.runId)
    );
  };

  return (
    <form className="site-secret-card" onSubmit={(event) => void save(event)} autoComplete="off">
      <Title approval={approval} fallback={`Add a ${vaultKey.name} key`} />
      <ApprovalDecisionRow
        approval={approval}
        context={
          <ApprovalSections kind="secret">
            {vaultKey.reason && <div className="text-sm text-muted">{vaultKey.reason}</div>}
            <div className="text-sm text-muted">
              {`Arden uses it only on ${keyAddressesSaid(vaultKey)} and never shows it to the agent.`}
            </div>
            <div className="approval-secret-field">
              <Input
                type="password"
                size="sm"
                autoFocus={live}
                tabIndex={live ? 0 : -1}
                aria-label={`${vaultKey.name} key`}
                placeholder="Key"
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
        disabled={!live || saving}
        allowDisabled={value.trim().length === 0}
        onDecision={(decision) => {
          if (decision === "approve") void save();
          else if (decision === "reject")
            onDismissWith("reject", () =>
              respondToApproval(approval.toolId, false, "", "none", approval.runId)
            );
        }}
      />
    </form>
  );
}
