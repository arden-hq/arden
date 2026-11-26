import { SettingsRows } from "@/components/layout/SettingsRows";
import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import { usePresenceInert } from "@/lib/motion/presence";
import { useRef, useState, type JSX } from "react";

import {
  cancelGoogleOAuth,
  disconnectGoogleAccount,
  prepareGoogleClientReplacement,
  startGoogleOAuth
} from "@/api/google";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { TabPanels } from "@/components/ui/TabPanels";
import {
  GOOGLE_SERVICES,
  GOOGLE_SERVICE_META,
  accountsForGoogleService
} from "@/features/settings/components/googleServices";
import { GoogleClientSetup } from "@/features/settings/components/GoogleClientSetup";
import {
  SettingsDataRow,
  SettingsError,
  SettingsSettingRow,
  SettingsStatus,
  SettingsSubPage
} from "@/features/settings/components/SettingsPage";
import { ToolsSection } from "@/features/settings/components/mcp/ToolsSection";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import { CardBlock, Stack, Section } from "@/components/layout/Layout";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import {
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_CLIENT_REPLACEMENT_STATUS
} from "@/lib/protocolValues/google";

function authorizationFor(account: GoogleAccount, service: GoogleServiceId) {
  return account.authorizations.find((authorization) => authorization.service === service);
}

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
  const mutation = useMutationState();
  const { error, run } = mutation;
  const [importing, setImporting] = useState(false);
  const busy = mutation.busy || importing;
  const [settingUpClient, setSettingUpClient] = useState(false);
  const [clientUpdated, setClientUpdated] = useState(false);
  const meta = GOOGLE_SERVICE_META[service];
  const bound = accountsForGoogleService(accounts, service);
  const signInTitle = bound.length === 0 ? "Connect an account" : "Add another account";
  const showSetup = !oauthConfigured || settingUpClient;

  function authorize(target = service): void {
    void run(async () => {
      const result = await startGoogleOAuth(target);
      try {
        await openAuthorization(result.authorizationUrl);
      } catch (cause) {
        await cancelGoogleOAuth();
        throw cause;
      }
      await onChanged();
    });
  }

  function replaceClient(): void {
    void run(async () => {
      const receipt = await prepareGoogleClientReplacement(accounts.length > 0);
      await onChanged();
      if (receipt.status === GOOGLE_CLIENT_REPLACEMENT_STATUS.blocked)
        throw new Error("Google connections changed. Review the accounts and try again.");
      setSettingUpClient(true);
    });
  }

  function disconnect(account: GoogleAccount): void {
    void run(async () => {
      await disconnectGoogleAccount(service, account.id);
      await onChanged();
    });
  }

  return (
    <div className="settings-subview">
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
        >
          <Stack gap="md">
            {!clientSettings && error !== null && (
              <SettingsError title="Couldn’t update connection" message={error} />
            )}
            <SettingsRows>
              {(clientSettings ? [] : bound).map((account) => {
                const lapsed =
                  authorizationFor(account, service)?.status !== GOOGLE_AUTHORIZATION_STATUS.ready;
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
                          onConfirm={() => disconnect(account)}
                        >
                          Disconnect
                        </ConfirmAction>
                      </>
                    }
                  />
                );
              })}
              <TabPanels value={showSetup ? "setup" : "sign-in"} direction={showSetup ? 1 : -1}>
                {showSetup ? (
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
                ) : (
                  <>
                    {clientSettings && (
                      <CardBlock>
                        <p>Client updated. Reconnect the Google services you use.</p>
                        <div className="flex flex-wrap gap-2">
                          {GOOGLE_SERVICES.map((target) => (
                            <Button
                              key={target}
                              size="sm"
                              disabled={busy}
                              onClick={() => authorize(target)}
                            >
                              Connect {GOOGLE_SERVICE_META[target].label}
                            </Button>
                          ))}
                        </div>
                      </CardBlock>
                    )}
                    {!clientSettings && (
                      <SignInBranch
                        title={clientUpdated ? "Reconnect an account" : signInTitle}
                        busy={busy}
                        onAuthorize={() => authorize()}
                      />
                    )}
                  </>
                )}
              </TabPanels>
            </SettingsRows>
          </Stack>
        </Section>
      )}
      {oauthConfigured && (
        <Section label={clientSettings ? "Client settings" : "Google sign-in"}>
          <SettingsRows>
            <SettingsSettingRow
              title="Google client"
              control={
                <>
                  {settingUpClient && (
                    <Button disabled={busy} onClick={() => setSettingUpClient(false)}>
                      Cancel setup
                    </Button>
                  )}
                  {!settingUpClient && accounts.length > 0 && (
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
                  )}
                  {!settingUpClient && accounts.length === 0 && (
                    <Button disabled={busy} onClick={replaceClient}>
                      Change Google client
                    </Button>
                  )}
                </>
              }
            />
          </SettingsRows>
        </Section>
      )}
      {!clientSettings && <ToolsSection sources={[service]} />}
    </div>
  );
}

function SetupBranch({
  takeFocus,
  children
}: {
  takeFocus: boolean;
  children: JSX.Element;
}): JSX.Element {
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
}): JSX.Element {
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
