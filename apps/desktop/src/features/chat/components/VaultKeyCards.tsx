import { useState, type FormEvent } from "react";
import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { listWords } from "@arden-hq/std/count";
import { APPROVAL_DECISION } from "@/actions/approvals";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import {
  KEY_READ_KIND,
  addressError,
  addressesShown,
  keyExists,
  localAddressLine,
  readAskAddresses
} from "@/domain/vault/vaultKeys";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { useMutationState } from "@/hooks/useMutationState";
import { vaultBridge, type VaultSaveAnswer } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";
import { SecretApprovalCard } from "./SecretApprovalCard";
import {
  dismissApprovalDecision,
  dismissApprovalOutcome,
  type ApprovalDismiss
} from "./chatApprovals";

type VaultKeyDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.vaultKey }
>;

interface CardProps {
  approval: ApprovalState;
  vaultKey: VaultKeyDetail;
  live: boolean;
  onDismissWith: ApprovalDismiss;
}

const NO_ADDRESS = "Add at least one address the key may go to.";

export function KeyUseCard({
  approval,
  vaultKey,
  live,
  onDismissWith
}: CardProps): React.JSX.Element {
  const localLine = localAddressLine(vaultKey.addresses);
  return (
    <SecretApprovalCard
      approval={approval}
      fallbackTitle={`Use your ${vaultKey.name} key?`}
      disabled={!live}
      onDecision={(decision) => dismissApprovalDecision(approval, decision, onDismissWith)}
    >
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-ink">
        {`Arden sends it only to ${listWords([...vaultKey.addresses])}.`}
      </div>
      {localLine && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{localLine}</div>
      )}
      {vaultKey.reason && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
          {vaultKey.reason}
        </div>
      )}
    </SecretApprovalCard>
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
    if (reply.answer === "exists") {
      setTaken(true);
      return;
    }
    setDismissing(true);
    setValue("");
    dismissApprovalOutcome(approval, true, onDismissWith);
  };
  let keyError: string | undefined;
  if (taken) keyError = keyExists(vaultKey.name);
  else if (error !== null) keyError = SAVE_FAILED;

  return (
    <SecretApprovalCard
      approval={approval}
      fallbackTitle={`Add a ${vaultKey.name} key`}
      disabled={!live || saving}
      allowDisabled={!ready}
      onSubmit={(event) => void save(event)}
      onDecision={(decision) => {
        if (decision === APPROVAL_DECISION.approve) void save();
        else if (decision === APPROVAL_DECISION.reject)
          dismissApprovalOutcome(approval, false, onDismissWith);
      }}
    >
      {vaultKey.reason && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
          {vaultKey.reason}
        </div>
      )}
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
        Arden sends it only to the addresses below and never shows it to the agent.
      </div>
      {local && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{local}</div>
      )}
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
          error={keyError}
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
    </SecretApprovalCard>
  );
}
