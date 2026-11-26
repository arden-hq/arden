import { useState, type FormEvent } from "react";
import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { listWords } from "@arden-hq/std/count";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useMutationState } from "@/hooks/useMutationState";
import { APPROVAL_DECISION, respondToApproval, standingGrantOf } from "@/actions/approvals";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import {
  addressError,
  addressesShown,
  keyExists,
  localAddressLine,
  readAskAddresses,
  KEY_READ_KIND
} from "@/domain/vault/vaultKeys";
import { vaultBridge } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";
import { VAULT_SAVE_ANSWER, type VaultSaveAnswer } from "@/lib/desktop/bridgeValues";

type VaultKeyDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.vaultKey }
>;

interface CardProps {
  approval: ApprovalState;
  vaultKey: VaultKeyDetail;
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
              {`Arden sends it only to ${listWords([...vaultKey.addresses])}.`}
            </div>
            {localAddressLine(vaultKey.addresses) && (
              <div className="text-sm text-muted">{localAddressLine(vaultKey.addresses)}</div>
            )}
            {vaultKey.reason && <div className="text-sm text-muted">{vaultKey.reason}</div>}
          </ApprovalSections>
        }
        onDecision={(decision) =>
          onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () =>
            respondToApproval(
              approval.toolId,
              decision !== APPROVAL_DECISION.reject,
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
  const ready = value.trim().length > 0 && addresses.kind === KEY_READ_KIND.ok && !taken;
  const local = localAddressLine(addresses.kind === KEY_READ_KIND.ok ? addresses.addresses : []);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || addresses.kind !== KEY_READ_KIND.ok || saving) return;
    const reply: { answer?: VaultSaveAnswer } = {};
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
    if (reply.answer === VAULT_SAVE_ANSWER.exists) {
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
                  (addresses.kind === KEY_READ_KIND.incomplete ? NO_ADDRESS : undefined)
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

const NO_ADDRESS = "Add at least one address the key may go to.";
