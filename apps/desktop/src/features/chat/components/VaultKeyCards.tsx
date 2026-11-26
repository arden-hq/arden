import { useState, type FormEvent } from "react";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useMutationState } from "@/hooks/useMutationState";
import { respondToApproval } from "@/actions/approvals";
import { standingGrantOf } from "@/domain/approval/approvalDecision";
import { keyAddressesSaid, type VaultKeyApproval } from "@/domain/approval/vaultKeyApproval";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import {
  addressError,
  addressesShown,
  keyExists,
  localAddressLine,
  readAskAddresses
} from "@/domain/vault/vaultKeys";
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
export function KeyUseCard({
  approval,
  vaultKey,
  live,
  onDismissWith
}: CardProps): React.JSX.Element {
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
            {localAddressLine(vaultKey.addresses) && (
              <div className="text-sm text-muted">{localAddressLine(vaultKey.addresses)}</div>
            )}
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
 * "Add a Todoist key": the user pastes the key into a masked field and checks where it may go.
 * "Send only to" starts with the agent's suggestion; only what the user leaves there is saved.
 * Arden saves it from the renderer's own bridge; the agent learns only that it was saved, and
 * the run may use it (the engine allows it for this run only, never as a standing rule).
 */
export function KeyAskCard({
  approval,
  vaultKey,
  live,
  onDismissWith
}: CardProps): React.JSX.Element {
  const [value, setValue] = useState("");
  const [sendTo, setSendTo] = useState(() => addressesShown(vaultKey.addresses));
  const [taken, setTaken] = useState(false);
  const { busy, error, run, reset } = useMutationState();
  const [dismissing, setDismissing] = useState(false);
  const saving = busy || dismissing;
  const addresses = readAskAddresses(sendTo);
  const ready = value.trim().length > 0 && addresses.kind === "ok" && !taken;
  const local = localAddressLine(addresses.kind === "ok" ? addresses.addresses : []);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || addresses.kind !== "ok" || saving) return;
    const reply: { answer?: "saved" | "exists" } = {};
    const saved = await run(async () => {
      reply.answer = await vaultBridge().saveKey({
        name: vaultKey.name,
        value: value.trim(),
        addresses: [...addresses.addresses],
        onlyNew: true,
        fromCard: true
      });
    });
    if (!saved) return;
    if (reply.answer === "exists") {
      setTaken(true);
      return;
    }
    setDismissing(true);
    setValue("");
    onDismissWith("approve", () =>
      respondToApproval(approval.toolId, true, "", "none", approval.runId)
    );
  };
  const keyError = () => {
    if (taken) return keyExists(vaultKey.name);
    return error !== null ? SAVE_FAILED : undefined;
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
              Arden sends it only to the addresses below and never shows it to the agent.
            </div>
            {local && <div className="text-sm text-muted">{local}</div>}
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
                error={keyError()}
                onChange={(event) => {
                  reset();
                  setValue(event.target.value);
                }}
              />
            </div>
            <div className="approval-secret-field">
              {/* Wraps, so every address the agent suggested is in plain sight. */}
              <Textarea
                rows={1}
                tabIndex={live ? 0 : -1}
                aria-label="Send only to"
                placeholder="api.todoist.com, todoist.com"
                autoComplete="off"
                spellCheck={false}
                value={sendTo}
                disabled={saving}
                error={
                  addressError(addresses) ??
                  (addresses.kind === "incomplete" ? NO_ADDRESS : undefined)
                }
                onChange={(event) => {
                  reset();
                  setSendTo(event.target.value.replace(/\n/g, " "));
                }}
              />
            </div>
          </ApprovalSections>
        }
        disabled={!live || saving}
        allowDisabled={!ready}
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

const NO_ADDRESS = "Add at least one address the key may go to.";
