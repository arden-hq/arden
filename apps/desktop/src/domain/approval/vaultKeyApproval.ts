import { listWords } from "@arden-hq/std/count";
import { fitsCard } from "@arden-hq/std/vault-key";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";

export interface VaultKeyApproval {
  readonly kind: VaultKeyApprovalKind;
  readonly name: string;
  readonly addresses: readonly string[];
  readonly reason: string | null;
}

export const VAULT_KEY_APPROVAL_KIND = { use: "use", ask: "ask" } as const;
type VaultKeyApprovalKind = (typeof VAULT_KEY_APPROVAL_KIND)[keyof typeof VAULT_KEY_APPROVAL_KIND];

export function readVaultKeyApproval(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): VaultKeyApproval | null {
  const card = toolDisplay(toolName).card;
  if (
    (card !== TOOL_DISPLAY_CARD.vaultKeyUse && card !== TOOL_DISPLAY_CARD.vaultKeyAsk) ||
    !presentation
  )
    return null;
  const field = (label: string) => presentation.fields.find((row) => row.label === label)?.value;
  const name = field(APPROVAL_FIELD_LABEL.key);
  const sendTo = field(APPROVAL_FIELD_LABEL.sendTo);
  if (name === undefined || sendTo === undefined) return null;
  const addresses = sendTo
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (addresses.length === 0) return null;
  if (card === TOOL_DISPLAY_CARD.vaultKeyAsk && !fitsCard(addresses)) return null;
  return {
    kind: card === TOOL_DISPLAY_CARD.vaultKeyUse ? "use" : "ask",
    name,
    addresses,
    reason: field(APPROVAL_FIELD_LABEL.reason) ?? null
  };
}

export const keyAddressesSaid = (key: VaultKeyApproval): string => listWords([...key.addresses]);
