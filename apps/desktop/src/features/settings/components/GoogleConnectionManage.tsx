import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import { useRef, useState, type JSX } from "react";
import {
  cancelGoogleOAuth,
  disconnectGoogleAccount,
  prepareGoogleClientReplacement
} from "@/api/google";
import { CardBlock, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { TabPanels } from "@/components/ui/TabPanels";
import { ConnectionEventsSection } from "@/features/settings/components/ConnectionEventsSection";
import {
  SettingsDataRow,
  SettingsError,
  SettingsSettingRow,
  SettingsStatus,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { ToolsSection } from "@/features/settings/components/ToolsTab";
import { googleSignalConnectionId } from "@/features/settings/lib/connectionEvents";
import { GOOGLE_SERVICE_ANCHOR } from "@/features/settings/lib/settingsTarget";
import {
  accountsForGoogleService,
  GOOGLE_SERVICE_META,
  GOOGLE_SERVICES,
  googleSetupError,
  startAndOpenGoogleOAuth,
  type GoogleClientImportReceipt
} from "@/actions/googleSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { googleBridge } from "@/lib/desktop/bridge";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { usePresenceInert } from "@/lib/motion/presence";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

const GOOGLE_SETUP_GUIDE =
  "https://developers.google.com/workspace/guides/create-credentials#desktop-app";

export function GoogleConnectionManage({
  service,
  clientSettings = false,
  accounts,
  oauthConfigured,
  pendingOAuth,
  onClose,
  onChanged
}: {
  service: GoogleServiceId;
  clientSettings?: boolean;
  accounts: ReadonlyArray<GoogleAccount>;
  oauthConfigured: boolean;
  pendingOAuth: ReadonlyArray<GoogleServiceId>;
  onClose: () => void;
  onChanged: () => Promise<void>;
}): JSX.Element {
  const { busy: mutating, error, run } = useMutationState();
  const [importing, setImporting] = useState(false);
  const [settingUpClient, setSettingUpClient] = useState(false);
  const [clientUpdated, setClientUpdated] = useState(false);
  const busy = mutating || importing;
  const meta = GOOGLE_SERVICE_META[service];
  const bound = accountsForGoogleService(accounts, service);
  const showSetup = !oauthConfigured || settingUpClient;
  const signalConnectionId = googleSignalConnectionId(service);
  const allAccountsLapsed =
    bound.length > 0 &&
    bound.every(
      (account) =>
        account.authorizations.find((auth) => auth.service === service)?.status !== "ready"
    );

  const authorize = (target = service) =>
    void run(async () => {
      await startAndOpenGoogleOAuth(target);
      await onChanged();
    });
  const replaceClient = () =>
    void run(async () => {
      const receipt = await prepareGoogleClientReplacement(accounts.length > 0);
      await onChanged();
      if (receipt.status === "blocked")
        throw new Error("Google connections changed. Review the accounts and try again.");
      setSettingUpClient(true);
    });

  let signInTitle = bound.length === 0 ? "Connect an account" : "Add another account";
  if (clientUpdated) signInTitle = "Reconnect an account";

  let tabContent: JSX.Element;
  if (showSetup) {
    tabContent = (
      <SetupBranch takeFocus={settingUpClient}>
        <GoogleClientSetup
          onBusyChange={setImporting}
          onConfigured={async () => {
            await onChanged();
            setSettingUpClient(false);
            setClientUpdated(true);
          }}
        />
      </SetupBranch>
    );
  } else if (clientSettings) {
    tabContent = (
      <CardBlock>
        <p>Client updated. Reconnect the Google services you use.</p>
        <Stack row>
          {GOOGLE_SERVICES.map((target) => (
            <Button key={target} size="sm" disabled={busy} onClick={() => authorize(target)}>
              Connect {GOOGLE_SERVICE_META[target].label}
            </Button>
          ))}
        </Stack>
      </CardBlock>
    );
  } else {
    tabContent = <SignInBranch title={signInTitle} busy={busy} onAuthorize={() => authorize()} />;
  }

  let clientControl: JSX.Element;
  if (settingUpClient) {
    clientControl = (
      <Button size="sm" disabled={busy} onClick={() => setSettingUpClient(false)}>
        Cancel setup
      </Button>
    );
  } else if (accounts.length > 0) {
    clientControl = (
      <ConfirmAction
        label="Change Google client"
        description={`Disconnect all ${accounts.length} Google ${accounts.length === 1 ? "account" : "accounts"} from Gmail, Calendar and Drive, and cancel pending sign-ins. Then choose a new Desktop client JSON. Cancelling the file picker leaves accounts disconnected.`}
        confirmLabel="Disconnect and continue"
        busy={busy}
        tone="neutral"
        onConfirm={replaceClient}
      >
        Change
      </ConfirmAction>
    );
  } else {
    clientControl = (
      <Button size="sm" disabled={busy} onClick={replaceClient}>
        Change Google client
      </Button>
    );
  }

  return (
    <Stack gap="view">
      <SettingsSubPage
        title={clientSettings ? "Google sign-in" : meta.label}
        backLabel="Connections"
        onBack={onClose}
      />
      {clientSettings && error !== null && (
        <SettingsError title="Couldn’t update Google client" message={error} />
      )}
      {pendingOAuth.length > 0 && (
        <Section label="Pending sign-in">
          <SettingsRows>
            <SettingsDataRow
              columns="account"
              title="Google sign-in in progress"
              end={
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await cancelGoogleOAuth();
                      await onChanged();
                    })
                  }
                >
                  Cancel sign-in
                </Button>
              }
            />
          </SettingsRows>
        </Section>
      )}
      {(!clientSettings || showSetup || clientUpdated) && (
        <Section
          label={clientSettings ? "Connect Google" : "Accounts"}
          meta={clientSettings ? undefined : `${bound.length}`}
          anchor={clientSettings ? "google-client" : GOOGLE_SERVICE_ANCHOR[service]}
        >
          <Stack gap="md">
            {!clientSettings && error !== null && (
              <SettingsError title="Couldn’t update connection" message={error} />
            )}
            <SettingsRows>
              {(clientSettings ? [] : bound).map((account) => {
                const lapsed =
                  account.authorizations.find((a) => a.service === service)?.status !== "ready";
                return (
                  <SettingsDataRow
                    key={account.id}
                    columns="account"
                    title={account.email}
                    sub={
                      lapsed ? "Sign-in expired. Reconnect keeps its settings." : meta.accountLine
                    }
                    cell={lapsed ? <SettingsStatus word="Needs sign-in" tone="warn" /> : undefined}
                    end={
                      <>
                        {lapsed && (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy}
                            onClick={() => authorize()}
                          >
                            Reconnect
                          </Button>
                        )}
                        <ConfirmAction
                          label={`Disconnect ${account.email}`}
                          description={`${meta.label} tools stop using this account. You can sign in again later.`}
                          confirmLabel="Disconnect"
                          busy={busy}
                          onConfirm={() =>
                            void run(async () => {
                              await disconnectGoogleAccount(service, account.id);
                              await onChanged();
                            })
                          }
                        >
                          Disconnect
                        </ConfirmAction>
                      </>
                    }
                  />
                );
              })}
              <TabPanels value={showSetup ? "setup" : "sign-in"} direction={showSetup ? 1 : -1}>
                {tabContent}
              </TabPanels>
            </SettingsRows>
          </Stack>
        </Section>
      )}
      {!clientSettings && bound.length > 0 && signalConnectionId !== undefined && (
        <ConnectionEventsSection
          connectionId={signalConnectionId}
          connectionTitle={meta.label}
          authLapsed={allAccountsLapsed}
        />
      )}
      {oauthConfigured && (
        <Section
          label={clientSettings ? "Client settings" : "Google sign-in"}
          anchor={clientSettings && !showSetup && !clientUpdated ? "google-client" : undefined}
        >
          <SettingsRows>
            <SettingsSettingRow title="Google client" control={clientControl} />
          </SettingsRows>
        </Section>
      )}
      {!clientSettings && <ToolsSection sources={[service]} />}
    </Stack>
  );
}

function GoogleClientSetup({
  onConfigured,
  onBusyChange
}: {
  onConfigured: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { busy, error, run, fail } = useMutationState();
  const importClient = () => {
    onBusyChange?.(true);
    void run(
      async () => {
        const receipt: GoogleClientImportReceipt = await googleBridge().importClient();
        if (receipt.status === "failed") fail(googleSetupError(receipt.reason));
        if (receipt.status === "configured") await onConfigured();
      },
      (cause) =>
        `Google setup couldn’t finish. ${reportActionFailure("import Google client", cause)}`
    ).finally(() => onBusyChange?.(false));
  };
  return (
    <CardBlock>
      <p>
        Create a Desktop app OAuth client, download its JSON file, then import it here. You’ll sign
        in to Google afterward.
      </p>
      {error !== null && <SettingsError title="Setup needs attention" message={error} />}
      <Stack row>
        <Button
          size="sm"
          variant="quiet"
          onClick={() =>
            void openAuthorization(GOOGLE_SETUP_GUIDE).catch((cause: unknown) =>
              fail(
                `The setup guide couldn’t open. ${reportActionFailure("open Google setup guide", cause)}`
              )
            )
          }
        >
          Open setup guide
        </Button>
        <Button size="sm" disabled={busy} onClick={importClient}>
          {busy ? "Importing…" : "Import client file"}
        </Button>
      </Stack>
    </CardBlock>
  );
}

function SetupBranch({ takeFocus, children }: { takeFocus: boolean; children: JSX.Element }) {
  const presence = usePresenceInert();
  const host = useRef<HTMLDivElement>(null);
  useFocusWhen(takeFocus, () =>
    host.current?.querySelector<HTMLElement>("input, button, [href]")?.focus()
  );
  return (
    <div ref={host} {...presence}>
      {children}
    </div>
  );
}

function SignInBranch({
  title,
  busy,
  onAuthorize
}: {
  title: string;
  busy: boolean;
  onAuthorize: () => void;
}) {
  const presence = usePresenceInert();
  return (
    <div {...presence}>
      <SettingsDataRow
        columns="account"
        title={title}
        end={
          <Button size="sm" disabled={busy} onClick={onAuthorize}>
            Sign in
          </Button>
        }
      />
    </div>
  );
}
