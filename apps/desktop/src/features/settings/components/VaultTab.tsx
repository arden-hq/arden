import { useState, type ReactNode } from "react";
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
import { ContactDialog } from "@/features/settings/components/vault/ContactDialogs";
import { CardDialog } from "@/features/settings/components/vault/CardDialogs";
import { cardTitle } from "@arden-hq/std/vault-card";
import { cardSub } from "@/domain/vault/vaultCards";
import { passwordKey, secretNameShown, siteLabel } from "@/features/settings/lib/vaultPasswords";
import { addressesShown } from "@/domain/vault/vaultKeys";
import { contactSub } from "@/domain/vault/vaultContacts";
import { SettingsDataRow, SettingsError, SettingsSkeleton } from "./SettingsPage";

/** Settings → Vault: what Arden keeps for you. Passwords, keys, cards and contact details. */
export function VaultTab(): React.JSX.Element {
  return (
    <>
      <PasswordsSection />
      <KeysSection />
      <CardsSection />
      <ContactsSection />
    </>
  );
}

/**
 * One Vault section: its saved rows, then the Add row. While the list is read it shows one
 * skeleton row and a skeleton for Add; when the read fails, only the error with Retry.
 */
function VaultSection({
  failed,
  loading,
  addLabel,
  onAdd,
  onRetry,
  children
}: {
  /** "the passwords": what the error says it could not list. */
  failed: string | undefined;
  loading: boolean;
  addLabel: string;
  onAdd: () => void;
  onRetry: () => void;
  children: ReactNode;
}) {
  return (
    <Stack gap="md">
      {failed !== undefined && (
        <SettingsError
          title={`Couldn’t list ${failed}`}
          message="Arden couldn’t read them just now."
          onRetry={onRetry}
        />
      )}
      {failed === undefined && (
        <SettingsRows>
          {loading && (
            <SettingsDataRow
              columns="model"
              title={<SettingsSkeleton width={120} />}
              sub={<SettingsSkeleton width={80} />}
            />
          )}
          {children}
          <SettingsDataRow
            columns="model"
            title={addLabel}
            end={
              loading ? (
                <SettingsSkeleton width={48} />
              ) : (
                <Button size="sm" onClick={onAdd}>
                  Add
                </Button>
              )
            }
          />
        </SettingsRows>
      )}
    </Stack>
  );
}

/** A saved row's end: when it was saved. */
const savedCell = (savedAt: string | undefined) =>
  savedAt === undefined ? null : (
    <span className="settings-recipe-where">{`Saved ${formatRelativePastAgo(savedAt)}`}</span>
  );

/** Which dialog a section has open: a new item, or the saved one its row named. */
type ItemDialogTarget<Saved> =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: Saved };

/**
 * One section's dialog: which one is open, and a key that is new each time one opens, so a
 * closing dialog keeps its look while it leaves and a late close never shuts one opened since.
 */
function useItemDialog<Saved>() {
  const [dialog, setDialog] = useState<{
    target: ItemDialogTarget<Saved>;
    open: boolean;
    key: number;
  }>();
  const open = (target: ItemDialogTarget<Saved>) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  const close = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));
  return { dialog, open, close };
}

const readPasswords = (): Promise<SavedSiteSecret[]> => browserBridge().listSiteSecrets();

function PasswordsSection() {
  const read = useCachedRead("site-secrets", readPasswords);
  const { dialog, open, close } = useItemDialog<SavedSiteSecret>();
  const reread = () => void read.refresh();

  return (
    <Section label="Passwords">
      <VaultSection
        failed={!read.loading && read.error !== null ? "the passwords" : undefined}
        loading={read.value === undefined}
        addLabel="Add a password"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.value?.map((saved) => (
          <SettingsDataRow
            key={passwordKey(saved)}
            columns="model"
            onOpen={() => open({ kind: "edit", saved })}
            title={siteLabel(saved.origin)}
            tag={secretNameShown(saved)}
            sub={saved.userName}
            cell={savedCell(saved.savedAt)}
          />
        ))}
      </VaultSection>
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

function KeysSection() {
  const read = useCachedRead("vault-keys", readKeys);
  const servers = useCachedRead("vault-model-server-keys", readModelServerKeys);
  const openPanel = useStore((state) => state.openPanel);
  const { dialog, open, close } = useItemDialog<SavedVaultKey>();
  const reread = () => void read.refresh();

  return (
    <Section label="Keys">
      <VaultSection
        failed={!read.loading && read.error !== null ? "the keys" : undefined}
        loading={read.value === undefined}
        addLabel="Add a key"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.value?.map((saved) => (
          <SettingsDataRow
            key={saved.name}
            columns="model"
            onOpen={() => open({ kind: "edit", saved })}
            title={saved.name}
            sub={addressesShown(saved.addresses)}
            cell={savedCell(saved.savedAt)}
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
      </VaultSection>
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

const readCards = (): Promise<SavedVaultCard[]> => vaultBridge().listCards();

function CardsSection() {
  const read = useCachedRead("vault-cards", readCards);
  const { dialog, open, close } = useItemDialog<SavedVaultCard>();
  const reread = () => void read.refresh();

  return (
    <Section label="Cards">
      <VaultSection
        failed={!read.loading && read.error !== null ? "the cards" : undefined}
        loading={read.value === undefined}
        addLabel="Add a card"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.value?.map((saved) => (
          <SettingsDataRow
            key={saved.id}
            columns="model"
            onOpen={() => open({ kind: "edit", saved })}
            title={cardTitle(saved)}
            sub={cardSub(saved)}
            cell={savedCell(saved.savedAt)}
          />
        ))}
      </VaultSection>
      {dialog !== undefined && (
        <CardDialog
          key={dialog.key}
          open={dialog.open}
          {...(dialog.target.kind === "edit" ? { saved: dialog.target.saved } : {})}
          onClose={() => close(dialog.key)}
          onChanged={reread}
        />
      )}
    </Section>
  );
}

const readContacts = (): Promise<SavedVaultContact[]> => vaultBridge().listContacts();

function ContactsSection() {
  const read = useCachedRead("vault-contacts", readContacts);
  const { dialog, open, close } = useItemDialog<SavedVaultContact>();
  const reread = () => void read.refresh();

  return (
    <Section label="Contact details">
      <VaultSection
        failed={!read.loading && read.error !== null ? "the contact details" : undefined}
        loading={read.value === undefined}
        addLabel="Add contact details"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.value?.map((saved) => (
          <SettingsDataRow
            key={saved.id}
            columns="model"
            onOpen={() => open({ kind: "edit", saved })}
            title={saved.name}
            sub={contactSub(saved)}
            cell={savedCell(saved.savedAt)}
          />
        ))}
      </VaultSection>
      {dialog !== undefined && (
        <ContactDialog
          key={dialog.key}
          open={dialog.open}
          {...(dialog.target.kind === "edit" ? { saved: dialog.target.saved } : {})}
          onClose={() => close(dialog.key)}
          onChanged={reread}
        />
      )}
    </Section>
  );
}
