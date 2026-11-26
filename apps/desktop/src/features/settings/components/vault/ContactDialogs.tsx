import { useId, useState } from "react";
import { quoted } from "@arden-hq/std/count";
import { CONTACT_FIELD_LABEL, type ContactField } from "@arden-hq/std/vault-contact";
import { FieldPair, Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { InlineError } from "@/components/ui/InlineError";
import { useMutationState } from "@/hooks/useMutationState";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";
import {
  contactForm,
  readContactForm,
  type ContactForm,
  type ContactFormRead
} from "@/domain/vault/vaultContacts";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** The list changed: read it again. Called also when a save lands after Cancel. */
  onChanged: () => void;
}

/**
 * Settings → Vault → Contact details: Add (no `saved`, every field blank) or a row's item
 * (`saved`: its name as the title, every field editable, Delete details). Only Name is required.
 */
export function ContactDialog({
  open,
  onClose,
  onChanged,
  saved
}: DialogProps & { saved?: SavedVaultContact }): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState<ContactForm>(() => contactForm(saved));
  // A field's error shows once the field was left, or Save was pressed.
  const [left, setLeft] = useState<ReadonlySet<ContactField>>(new Set());
  const saving = useMutationState();
  const removal = useMutationState();
  const busy = saving.busy || removal.busy;
  const read = readContactForm(form, saved);
  const edit = (field: ContactField, value: string) => {
    saving.reset();
    setForm({ ...form, [field]: value });
  };

  const save = async () => {
    if (read.kind === "refused")
      setLeft(new Set([...left, ...Object.keys(read.messages)] as ContactField[]));
    if (read.kind !== "ready" || busy) return;
    const { contact } = read;
    const done = await saving.run(async () => {
      await vaultBridge().saveContact(
        saved === undefined ? { contact } : { id: saved.id, contact }
      );
    });
    if (!done) return;
    onChanged();
    onClose();
  };

  const remove = async () => {
    if (saved === undefined) return;
    const done = await removal.run(async () => {
      await vaultBridge().deleteContact(saved.id);
    });
    onChanged();
    if (done) onClose();
  };

  const field = (
    name: ContactField,
    extra: { autoFocus?: boolean; inputMode?: "email" | "tel" } = {}
  ) => (
    <Input
      label={CONTACT_FIELD_LABEL[name]}
      size="sm"
      spellCheck={false}
      autoComplete="off"
      value={form[name]}
      error={left.has(name) ? fieldError(read, name) : undefined}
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
      header={{ title: saved?.name ?? "Add contact details" }}
      footerStart={
        saved === undefined ? undefined : (
          <ConfirmAction
            label={`Delete ${quoted(saved.name)}`}
            description="Arden can’t fill in forms with these details again."
            confirmLabel="Delete"
            busy={removal.busy}
            disabled={busy}
            triggerSize="md"
            onConfirm={() => void remove()}
          >
            Delete details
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
            disabled={read.kind === "incomplete" || read.kind === "unchanged" || busy}
          >
            Save details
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
        {field("name", { autoFocus: true })}
        {field("email", { inputMode: "email" })}
        {field("phone", { inputMode: "tel" })}
        {field("addressLine1")}
        {field("addressLine2")}
        <FieldPair>
          {field("city")}
          {field("postalCode")}
        </FieldPair>
        <FieldPair>
          {field("region")}
          {field("country")}
        </FieldPair>
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
        {removal.error !== null && (
          <InlineError>Couldn’t delete them. They’re still saved.</InlineError>
        )}
      </Stack>
    </Dialog>
  );
}

const fieldError = (read: ContactFormRead, name: ContactField): string | undefined =>
  read.kind === "refused" ? read.messages[name] : undefined;
