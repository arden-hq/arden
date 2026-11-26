import { listWords } from "@arden-hq/std/count";
import { fitsCard } from "@arden-hq/std/vault-key";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";

/** A card about one saved key: using it ("use"), or asking the user to add it ("ask"). */
export interface VaultKeyApproval {
  readonly kind: "use" | "ask";
  readonly name: string;
  readonly addresses: readonly string[];
  readonly reason: string | null;
}

export function readVaultKeyApproval(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): VaultKeyApproval | null {
  const card = toolDisplay(toolName).card;
  if ((card !== "vault_key_use" && card !== "vault_key_ask") || !presentation) return null;
  const field = (label: string) => presentation.fields.find((row) => row.label === label)?.value;
  const name = field(APPROVAL_FIELD_LABEL.key);
  const sendTo = field(APPROVAL_FIELD_LABEL.sendTo);
  if (name === undefined || sendTo === undefined) return null;
  const addresses = sendTo
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (addresses.length === 0) return null;
  // The engine holds the agent's suggestion to the add-a-key card's limit; an ask past it is not
  // drawn as one. A saved key's own card may list all of its addresses.
  if (card === "vault_key_ask" && !fitsCard(addresses)) return null;
  return {
    kind: card === "vault_key_use" ? "use" : "ask",
    name,
    addresses,
    reason: field(APPROVAL_FIELD_LABEL.reason) ?? null
  };
}

/** Where the key goes, as the cards say it: "api.todoist.com and todoist.com". */
export const keyAddressesSaid = (key: VaultKeyApproval): string => listWords([...key.addresses]);
