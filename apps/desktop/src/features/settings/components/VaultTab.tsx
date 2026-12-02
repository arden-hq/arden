import { useState, type ReactNode } from "react";
import { Text } from "@/components/layout/Text";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { browserBridge, vaultBridge } from "@/lib/desktop/bridge";
import { queryClient } from "@/lib/data/queryClient";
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
import { DIALOG_MODE } from "@/features/settings/lib/dialogMode";
import { savedEndpointOf } from "@/features/settings/lib/endpointForm";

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

function VaultSection({
  failed,
  loading,
  addLabel,
  onAdd,
  onRetry,
  children
}: {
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

const savedCell = (savedAt: string | undefined) =>
  savedAt === undefined ? null : (
    <Text as="span" size="label" tone="muted" wrap="clip">
      {`Saved ${formatRelativePastAgo(savedAt)}`}
    </Text>
  );

type ItemDialogTarget<Saved> =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly saved: Saved };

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
  const read = useQuery({ queryKey: ["site-secrets"], queryFn: readPasswords }, queryClient);
  const { dialog, open, close } = useItemDialog<SavedSiteSecret>();
  const reread = () => void read.refetch();

  return (
    <Section label="Passwords">
      <VaultSection
        failed={!read.isFetching && read.error !== null ? "the passwords" : undefined}
        loading={read.data === undefined}
        addLabel="Add a password"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.data?.map((saved) => (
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
        (dialog.target.kind === DIALOG_MODE.add ? (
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

interface ModelServerKey {
  readonly id: string;
  readonly title: string;
}

const readModelServerKeys = async (): Promise<ModelServerKey[]> => {
  const endpoints = await getModelEndpointsApi();
  const search = savedEndpointOf(endpoints.search);
  const own =
    search === null || search.auth.kind === "provider"
      ? []
      : [{ id: search.kind, title: siteLabel(search.baseUrl) }];
  const chat = endpoints.chat
    .filter((server) => server.auth.kind === "bearer")
    .map((server) => ({ id: `chat:${server.id}`, title: server.group }));
  return [...chat, ...own];
};

function KeysSection() {
  const read = useQuery({ queryKey: ["vault-keys"], queryFn: readKeys }, queryClient);
  const servers = useQuery(
    { queryKey: ["vault-model-server-keys"], queryFn: readModelServerKeys },
    queryClient
  );
  const openPanel = useStore((state) => state.openPanel);
  const { dialog, open, close } = useItemDialog<SavedVaultKey>();
  const reread = () => void read.refetch();

  return (
    <Section label="Keys">
      <VaultSection
        failed={!read.isFetching && read.error !== null ? "the keys" : undefined}
        loading={read.data === undefined}
        addLabel="Add a key"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.data?.map((saved) => (
          <SettingsDataRow
            key={saved.name}
            columns="model"
            onOpen={() => open({ kind: "edit", saved })}
            title={saved.name}
            sub={addressesShown(saved.addresses)}
            cell={savedCell(saved.savedAt)}
          />
        ))}
        {servers.data?.map((server) => (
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
        (dialog.target.kind === DIALOG_MODE.add ? (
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
  const read = useQuery({ queryKey: ["vault-cards"], queryFn: readCards }, queryClient);
  const { dialog, open, close } = useItemDialog<SavedVaultCard>();
  const reread = () => void read.refetch();

  return (
    <Section label="Cards">
      <VaultSection
        failed={!read.isFetching && read.error !== null ? "the cards" : undefined}
        loading={read.data === undefined}
        addLabel="Add a card"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.data?.map((saved) => (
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
          {...(dialog.target.kind === DIALOG_MODE.edit ? { saved: dialog.target.saved } : {})}
          onClose={() => close(dialog.key)}
          onChanged={reread}
        />
      )}
    </Section>
  );
}

const readContacts = (): Promise<SavedVaultContact[]> => vaultBridge().listContacts();

function ContactsSection() {
  const read = useQuery({ queryKey: ["vault-contacts"], queryFn: readContacts }, queryClient);
  const { dialog, open, close } = useItemDialog<SavedVaultContact>();
  const reread = () => void read.refetch();

  return (
    <Section label="Contact details">
      <VaultSection
        failed={!read.isFetching && read.error !== null ? "the contact details" : undefined}
        loading={read.data === undefined}
        addLabel="Add contact details"
        onAdd={() => open({ kind: "add" })}
        onRetry={reread}
      >
        {read.data?.map((saved) => (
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
          {...(dialog.target.kind === DIALOG_MODE.edit ? { saved: dialog.target.saved } : {})}
          onClose={() => close(dialog.key)}
          onChanged={reread}
        />
      )}
    </Section>
  );
}
