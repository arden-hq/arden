import { useId, useState } from "react";
import { quoted } from "@arden-hq/std/count";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { InlineError } from "@/components/ui/InlineError";
import { useMutationState } from "@/hooks/useMutationState";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { vaultBridge } from "@/lib/desktop/bridge";
import { useShowSaved } from "./useShowSaved";
import {
  addressError,
  addressesShown,
  nameTaken,
  readAddKeyForm,
  readEditKeyForm,
  type AddKeyForm
} from "@/domain/vault/vaultKeys";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** The list changed: read it again. Called also when a save lands after Cancel. */
  onChanged: () => void;
}

const ADDRESS_PLACEHOLDER = "api.todoist.com, todoist.com";

/** Settings → Vault → Keys → Add: Name, Key with the eye, and Send only to. */
export function AddKeyDialog({ open, onClose, onChanged }: DialogProps): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState<AddKeyForm>({ name: "", key: "", addresses: "" });
  const [addressesTouched, setAddressesTouched] = useState(false);
  // The name the main process said is taken; cleared when the name changes.
  const [taken, setTaken] = useState<string>();
  const saving = useMutationState();
  const read = readAddKeyForm(form);
  const edit = (patch: Partial<AddKeyForm>) => {
    saving.reset();
    if (patch.name !== undefined) setTaken(undefined);
    setForm({ ...form, ...patch });
  };

  const save = async () => {
    if (read.kind !== "ready" || saving.busy) return;
    const { request } = read;
    const reply: { answer?: "saved" | "exists" } = {};
    const done = await saving.run(async () => {
      reply.answer = await vaultBridge().saveKey({ ...request, addresses: [...request.addresses] });
    });
    if (!done) return;
    if (reply.answer === "exists") {
      setTaken(request.name);
      return;
    }
    onChanged();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      header={{ title: "Add a key" }}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={read.kind !== "ready" || saving.busy || taken !== undefined}
          >
            Save key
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
        <Input
          label="Name"
          size="sm"
          autoFocus
          placeholder="Todoist"
          spellCheck={false}
          autoComplete="off"
          value={form.name}
          error={taken === undefined ? undefined : nameTaken(taken)}
          onChange={(event) => edit({ name: event.currentTarget.value })}
        />
        <Input
          label="Key"
          size="sm"
          type="password"
          spellCheck={false}
          autoComplete="off"
          value={form.key}
          onChange={(event) => edit({ key: event.currentTarget.value })}
        />
        <Input
          label="Send only to"
          size="sm"
          placeholder={ADDRESS_PLACEHOLDER}
          spellCheck={false}
          autoComplete="off"
          value={form.addresses}
          error={addressesTouched ? addressError(read) : undefined}
          onBlur={() => setAddressesTouched(true)}
          onChange={(event) => edit({ addresses: event.currentTarget.value })}
        />
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
      </Stack>
    </Dialog>
  );
}

/**
 * Settings → Vault → Keys → a row: the saved key named by `saved`. The eye shows the saved key
 * after Touch ID; pasting a new one replaces it, and an empty field keeps it.
 */
export function EditKeyDialog({
  open,
  saved,
  onClose,
  onChanged
}: DialogProps & { saved: SavedVaultKey }): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState({ key: "", addresses: addressesShown(saved.addresses) });
  const saving = useMutationState();
  const removal = useMutationState();
  const shown = useShowSaved({ kind: "key", name: saved.name });
  const busy = saving.busy || removal.busy;
  const read = readEditKeyForm(saved, form);
  const edit = (patch: Partial<typeof form>) => {
    saving.reset();
    setForm({ ...form, ...patch });
  };

  const save = async () => {
    if (read.kind !== "ready" || busy) return;
    const { request } = read;
    const done = await saving.run(async () => {
      await vaultBridge().saveKey({ ...request, addresses: [...request.addresses] });
    });
    if (!done) return;
    onChanged();
    onClose();
  };

  const remove = async () => {
    const done = await removal.run(async () => {
      await vaultBridge().deleteKey(saved.name);
    });
    onChanged();
    if (done) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      header={{ title: saved.name }}
      footerStart={
        <ConfirmAction
          label={`Delete ${quoted(saved.name)}`}
          description="Arden can’t use it again."
          confirmLabel="Delete"
          busy={removal.busy}
          disabled={busy}
          triggerSize="md"
          onConfirm={() => void remove()}
        >
          Delete key
        </ConfirmAction>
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
            disabled={read.kind !== "ready" || busy}
          >
            Save key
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
        <Input
          label="Key"
          size="sm"
          type="password"
          autoFocus
          placeholder="Saved. Paste a new key to replace it."
          spellCheck={false}
          autoComplete="off"
          showSaved={shown.showSaved}
          error={shown.error}
          value={form.key}
          onChange={(event) => edit({ key: event.currentTarget.value })}
        />
        <Input
          label="Send only to"
          size="sm"
          placeholder={ADDRESS_PLACEHOLDER}
          spellCheck={false}
          autoComplete="off"
          value={form.addresses}
          error={addressError(read)}
          onChange={(event) => edit({ addresses: event.currentTarget.value })}
        />
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
        {removal.error !== null && <InlineError>Couldn’t delete it. It’s still saved.</InlineError>}
      </Stack>
    </Dialog>
  );
}
