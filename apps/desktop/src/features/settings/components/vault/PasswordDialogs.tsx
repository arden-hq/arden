import { useId, useState } from "react";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { InlineError } from "@/components/ui/InlineError";
import { useMutationState } from "@/hooks/useMutationState";
import { SAVE_FAILED } from "@/domain/vault/vaultWords";
import { browserBridge } from "@/lib/desktop/bridge";
import { useShowSaved } from "./useShowSaved";
import {
  alreadySaved,
  deleteLabel,
  editChanged,
  editRequest,
  readAddForm,
  secretNameShown,
  siteLabel,
  SITE_REFUSED,
  type AddForm
} from "@/features/settings/lib/vaultPasswords";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** The list changed: read it again. Called also when a save lands after Cancel. */
  onChanged: () => void;
}

/** Settings → Vault → Passwords → Add: Site, User name and Password, with the eye. */
export function AddPasswordDialog({ open, onClose, onChanged }: DialogProps): React.JSX.Element {
  const formId = useId();
  const [form, setForm] = useState<AddForm>({ site: "", userName: "", password: "" });
  const [siteTouched, setSiteTouched] = useState(false);
  // The site the main process said already has a password; cleared when the site changes.
  const [exists, setExists] = useState<string>();
  const saving = useMutationState();
  const read = readAddForm(form);
  const edit = (patch: Partial<AddForm>) => {
    saving.reset();
    if (patch.site !== undefined) setExists(undefined);
    setForm({ ...form, ...patch });
  };

  const save = async () => {
    if (read.kind !== "ready" || saving.busy) return;
    const { request } = read;
    const reply: { answer?: "saved" | "exists" } = {};
    const done = await saving.run(async () => {
      reply.answer = await browserBridge().saveSiteSecret(request);
    });
    if (!done) return;
    if (reply.answer === "exists") {
      setExists(request.origin);
      return;
    }
    onChanged();
    onClose();
  };
  let siteError: string | undefined;
  if (exists !== undefined) siteError = alreadySaved(exists);
  else if (siteTouched && read.kind === "site_refused") siteError = SITE_REFUSED;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      header={{ title: "Add a password" }}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={read.kind !== "ready" || saving.busy || exists !== undefined}
          >
            Save password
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
          label="Site"
          size="sm"
          autoFocus
          placeholder="github.com"
          spellCheck={false}
          autoComplete="off"
          value={form.site}
          error={siteError}
          onBlur={() => setSiteTouched(true)}
          onChange={(event) => edit({ site: event.currentTarget.value })}
        />
        <Input
          label="User name"
          size="sm"
          spellCheck={false}
          autoComplete="off"
          value={form.userName}
          onChange={(event) => edit({ userName: event.currentTarget.value })}
        />
        <Input
          label="Password"
          size="sm"
          type="password"
          spellCheck={false}
          autoComplete="off"
          value={form.password}
          onChange={(event) => edit({ password: event.currentTarget.value })}
        />
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
      </Stack>
    </Dialog>
  );
}

/**
 * Settings → Vault → Passwords → a row: the saved password named by `saved`. The eye shows the saved
 * password after Touch ID; typing a new one replaces it, and an empty field keeps it.
 */
export function EditPasswordDialog({
  open,
  saved,
  onClose,
  onChanged
}: DialogProps & { saved: SavedSiteSecret }): React.JSX.Element {
  const formId = useId();
  const site = siteLabel(saved.origin);
  const name = secretNameShown(saved);
  const [form, setForm] = useState({ userName: saved.userName ?? "", password: "" });
  const saving = useMutationState();
  const removal = useMutationState();
  const shown = useShowSaved({ kind: "password", origin: saved.origin, name: saved.name });
  const busy = saving.busy || removal.busy;
  const changed = editChanged(saved, form);
  const edit = (patch: Partial<typeof form>) => {
    saving.reset();
    setForm({ ...form, ...patch });
  };

  const save = async () => {
    if (!changed || busy) return;
    const done = await saving.run(async () => {
      await browserBridge().saveSiteSecret(editRequest(saved, form));
    });
    if (!done) return;
    onChanged();
    onClose();
  };

  const remove = async () => {
    const done = await removal.run(async () => {
      await browserBridge().deleteSiteSecret({ origin: saved.origin, name: saved.name });
    });
    onChanged();
    if (done) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      header={{ title: site, meta: name }}
      footerStart={
        <ConfirmAction
          label={deleteLabel(saved)}
          description={`Arden can’t sign in to ${site} with it again.`}
          confirmLabel="Delete"
          busy={removal.busy}
          disabled={busy}
          triggerSize="md"
          onConfirm={() => void remove()}
        >
          Delete password
        </ConfirmAction>
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!changed || busy}>
            Save password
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
          label="User name"
          size="sm"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          value={form.userName}
          onChange={(event) => edit({ userName: event.currentTarget.value })}
        />
        <Input
          label="Password"
          size="sm"
          type="password"
          placeholder="Saved. Type a new password to replace it."
          spellCheck={false}
          autoComplete="off"
          showSaved={shown.showSaved}
          error={shown.error}
          value={form.password}
          onChange={(event) => edit({ password: event.currentTarget.value })}
        />
        {saving.error !== null && <InlineError>{SAVE_FAILED}</InlineError>}
        {removal.error !== null && <InlineError>Couldn’t delete it. It’s still saved.</InlineError>}
      </Stack>
    </Dialog>
  );
}
