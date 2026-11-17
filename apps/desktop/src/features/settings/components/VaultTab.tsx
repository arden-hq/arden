import { useState } from "react";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { useCachedRead } from "@/hooks/useCachedRead";
import { browserBridge } from "@/lib/desktop/bridge";
import { formatRelativePastAgo } from "@/lib/format/format";
import {
  AddPasswordDialog,
  EditPasswordDialog
} from "@/features/settings/components/vault/PasswordDialogs";
import { passwordKey, secretNameShown, siteLabel } from "@/features/settings/lib/vaultPasswords";
import { SettingsDataRow, SettingsError, SettingsSkeleton } from "./SettingsPage";

/** Settings → Vault: what Arden keeps for you. Passwords only for now. */
export function VaultTab() {
  return <PasswordsSection />;
}

const readPasswords = (): Promise<SavedSiteSecret[]> => browserBridge().listSiteSecrets();

/** Which password dialog is open: a new one, or the saved one the row named. */
type DialogTarget =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: SavedSiteSecret };

function PasswordsSection() {
  const read = useCachedRead("site-secrets", readPasswords);
  const [dialog, setDialog] = useState<{ target: DialogTarget; open: boolean; key: number }>();
  const passwords = read.value;
  const readFailed = !read.loading && read.error !== null;
  const open = (target: DialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  // Closes the dialog that asked, never one opened since.
  const close = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));
  const reread = () => void read.refresh();

  return (
    <Section label="Passwords">
      <Stack gap="md">
        {readFailed && (
          <SettingsError
            title="Couldn’t list the passwords"
            message="Arden couldn’t read them just now."
            onRetry={reread}
          />
        )}
        {!readFailed && (
          <SettingsRows>
            {passwords === undefined && (
              <SettingsDataRow
                columns="model"
                title={<SettingsSkeleton width={120} />}
                sub={<SettingsSkeleton width={80} />}
              />
            )}
            {passwords?.map((saved) => (
              <PasswordRow
                key={passwordKey(saved)}
                saved={saved}
                onOpen={() => open({ kind: "edit", saved })}
              />
            ))}
            <SettingsDataRow
              columns="model"
              title="Add a password"
              end={
                passwords === undefined ? (
                  <SettingsSkeleton width={48} />
                ) : (
                  <Button size="sm" onClick={() => open({ kind: "add" })}>
                    Add
                  </Button>
                )
              }
            />
          </SettingsRows>
        )}
      </Stack>
      {dialog !== undefined &&
        (dialog.target.kind === "add" ? (
          <AddPasswordDialog
            key={dialog.key}
            open={dialog.open}
            onClose={() => close(dialog.key)}
            onChanged={reread}
          />
        ) : (
          <EditPasswordDialog
            key={dialog.key}
            open={dialog.open}
            saved={dialog.target.saved}
            onClose={() => close(dialog.key)}
            onChanged={reread}
          />
        ))}
    </Section>
  );
}

function PasswordRow({ saved, onOpen }: { saved: SavedSiteSecret; onOpen: () => void }) {
  const site = siteLabel(saved.origin);
  return (
    <SettingsDataRow
      columns="model"
      onOpen={onOpen}
      title={site}
      tag={secretNameShown(saved)}
      sub={saved.userName}
      cell={
        saved.savedAt === undefined ? null : (
          <span className="settings-recipe-where">
            {`Saved ${formatRelativePastAgo(saved.savedAt)}`}
          </span>
        )
      }
    />
  );
}
