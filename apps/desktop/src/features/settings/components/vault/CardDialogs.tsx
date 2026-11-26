import { useId, useState } from "react";
import { quoted } from "@arden-hq/std/count";
import { cardTitle, type CardField } from "@arden-hq/std/vault-card";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { InlineError } from "@/components/ui/InlineError";
import { Select } from "@/components/ui/Select";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";
import {
  billingChoices,
  CARD_EXISTS,
  CARD_FIELD_LABEL,
  cardForm,
  readCardForm,
  type CardForm,
  type CardFormRead
} from "@/domain/vault/vaultCards";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** The list changed: read it again. Called also when a save lands after Cancel. */
  onChanged: () => void;
}

const readContacts = (): Promise<SavedVaultContact[]> => vaultBridge().listContacts();

/**
 * Settings → Vault → Cards: Add (no `saved`: number, expiry, security code, name on card and
 * billing address) or a row's card (`saved`: "Visa ending 4242" as the title; the number is fixed,
 * so only Expires, Name on card and Billing address change; Delete card).
 */
export function CardDialog({
  open,
  onClose,
  onChanged,
  saved
}: DialogProps & { saved?: SavedVaultCard }): React.JSX.Element {
  const formId = useId();
  const contacts = useCachedRead("vault-contacts", readContacts);
  const [form, setForm] = useState<CardForm>(() => cardForm(saved));
  // A field's error shows once the field was left, or Save was pressed.
  const [left, setLeft] = useState<ReadonlySet<CardField>>(new Set());
  const [exists, setExists] = useState(false);
  const saving = useMutationState();
  const removal = useMutationState();
  const busy = saving.busy || removal.busy;
  const read = readCardForm(form, new Date(), saved);
  const title = saved === undefined ? "Add a card" : cardTitle(saved);
  const edit = (field: CardField, value: string) => {
    saving.reset();
    if (field === "number") setExists(false);
    setForm({ ...form, [field]: value });
  };

  const save = async () => {
    if (read.kind === "refused")
      setLeft(new Set([...left, ...(Object.keys(read.messages) as CardField[])]));
    if (read.kind !== "ready" || busy || exists) return;
    const { card } = read;
    const answer: { value?: "saved" | "exists" } = {};
    const done = await saving.run(async () => {
      answer.value =
        saved === undefined
          ? await vaultBridge().addCard(card)
          : await vaultBridge().changeCard({
              id: saved.id,
              change: {
                expiry: card.expiry,
                nameOnCard: card.nameOnCard,
                billingContactId: card.billingContactId
              }
            });
    });
    if (!done) return;
    if (answer.value === "exists") {
      setExists(true);
      return;
    }
    onChanged();
    onClose();
  };

  const remove = async () => {
    if (saved === undefined) return;
    const done = await removal.run(async () => {
      await vaultBridge().deleteCard(saved.id);
    });
    onChanged();
    if (done) onClose();
  };

  const field = (
    name: CardField,
    extra: {
      autoFocus?: boolean;
      type?: "password";
      placeholder?: string;
      inputMode?: "numeric";
    } = {}
  ) => (
    <Input
      label={CARD_FIELD_LABEL[name]}
      size="sm"
      spellCheck={false}
      autoComplete="off"
      value={form[name]}
      error={name === "number" && exists ? CARD_EXISTS : shownError(left, read, name)}
      onBlur={() => setLeft(new Set([...left, name]))}
      onChange={(event) => edit(name, event.currentTarget.value)}
      {...extra}
    />
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      header={{ title }}
      footerStart={
        saved === undefined ? undefined : (
          <ConfirmAction
            label={`Delete ${quoted(title)}`}
            description="Arden can’t pay with it again."
            confirmLabel="Delete"
            busy={removal.busy}
            disabled={busy}
            triggerSize="md"
            onConfirm={() => void remove()}
          >
            Delete card
          </ConfirmAction>
        )
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={read.kind === "incomplete" || read.kind === "unchanged" || busy || exists}
          >
            Save card
          </Button>
        </>
      }
    >
      <Stack
        as="form"
        id={formId}
        gap="md"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {saved === undefined && field("number", { autoFocus: true, inputMode: "numeric" })}
        {field("expiry", {
          placeholder: "MM/YY",
          ...(saved === undefined ? {} : { autoFocus: true })
        })}
        {saved === undefined && field("securityCode", { type: "password", inputMode: "numeric" })}
        {field("nameOnCard")}
        <Select
          label={CARD_FIELD_LABEL.billingContactId}
          size="sm"
          value={form.billingContactId}
          options={billingChoices(contacts.value ?? [])}
          onChange={(value) => edit("billingContactId", value)}
        />
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
        {removal.error !== null && <InlineError>Couldn’t delete it. It’s still saved.</InlineError>}
      </Stack>
    </Dialog>
  );
}

/** A refused field's message, once the field was left or Save was pressed. */
const shownError = (
  left: ReadonlySet<CardField>,
  read: CardFormRead,
  name: CardField
): string | undefined =>
  left.has(name) && read.kind === "refused" ? read.messages[name] : undefined;
