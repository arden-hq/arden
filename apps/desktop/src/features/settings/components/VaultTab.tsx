import { useState } from "react";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { useCachedRead } from "@/hooks/useCachedRead";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { browserBridge, vaultBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import { formatRelativePastAgo } from "@/lib/format/format";
import {
  AddPasswordDialog,
  EditPasswordDialog
} from "@/features/settings/components/vault/PasswordDialogs";
import { AddKeyDialog, EditKeyDialog } from "@/features/settings/components/vault/KeyDialogs";
import { passwordKey, secretNameShown, siteLabel } from "@/features/settings/lib/vaultPasswords";
import { addressesShown } from "@/features/settings/lib/vaultKeys";
import { SettingsDataRow, SettingsError, SettingsSkeleton } from "./SettingsPage";

/** Settings → Vault: what Arden keeps for you. Passwords and keys for now. */
export function VaultTab() {
  return (
    <>
      <PasswordsSection />
      <KeysSection />
    </>
  );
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

const readKeys = (): Promise<SavedVaultKey[]> => vaultBridge().listKeys();

/** A model server's key, as the Keys section lists it: Arden's own, never offered to the agent. */
interface ModelServerKey {
  readonly id: string;
  readonly title: string;
}

const readModelServerKeys = async (): Promise<ModelServerKey[]> => {
  const endpoints = await getModelEndpointsApi();
  const own = [endpoints.search, endpoints.decision].flatMap((endpoint) =>
    endpoint === null ? [] : [{ id: endpoint.kind, title: siteLabel(endpoint.baseUrl) }]
  );
  const chat = endpoints.chat
    .filter((server) => server.auth.kind === "bearer")
    .map((server) => ({ id: `chat:${server.id}`, title: server.group }));
  return [...chat, ...own];
};

type KeyDialogTarget =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: SavedVaultKey };

function KeysSection() {
  const read = useCachedRead("vault-keys", readKeys);
  const servers = useCachedRead("vault-model-server-keys", readModelServerKeys);
  const openPanel = useStore((state) => state.openPanel);
  const [dialog, setDialog] = useState<{ target: KeyDialogTarget; open: boolean; key: number }>();
  const keys = read.value;
  const readFailed = !read.loading && read.error !== null;
  const open = (target: KeyDialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  const close = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));
  const reread = () => void read.refresh();

  return (
    <Section label="Keys">
      <Stack gap="md">
        {readFailed && (
          <SettingsError
            title="Couldn’t list the keys"
            message="Arden couldn’t read them just now."
            onRetry={reread}
          />
        )}
        {!readFailed && (
          <SettingsRows>
            {keys === undefined && (
              <SettingsDataRow
                columns="model"
                title={<SettingsSkeleton width={120} />}
                sub={<SettingsSkeleton width={80} />}
              />
            )}
            {keys?.map((saved) => (
              <SettingsDataRow
                key={saved.name}
                columns="model"
                onOpen={() => open({ kind: "edit", saved })}
                title={saved.name}
                sub={addressesShown(saved.addresses)}
                cell={
                  <span className="settings-recipe-where">
                    {`Saved ${formatRelativePastAgo(saved.savedAt)}`}
                  </span>
                }
              />
            ))}
            {servers.value?.map((server) => (
              <SettingsDataRow
                key={server.id}
                columns="model"
                onOpen={() => openPanel({ panel: "settings", tab: "models" })}
                title={server.title}
                sub="Model server. Only Arden uses it."
              />
            ))}
            <SettingsDataRow
              columns="model"
              title="Add a key"
              end={
                keys === undefined ? (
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
          <AddKeyDialog
            key={dialog.key}
            open={dialog.open}
            onClose={() => close(dialog.key)}
            onChanged={reread}
          />
        ) : (
          <EditKeyDialog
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
