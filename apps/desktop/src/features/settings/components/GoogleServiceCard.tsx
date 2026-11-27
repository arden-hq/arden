import { ICON } from "@/lib/theme/icons";
import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import type { JSX } from "react";

import { cancelGoogleOAuth, startGoogleOAuth } from "@/api/google";
import { BrandMark } from "@/components/brand/BrandMark";
import { ConnectionAction } from "@/features/settings/components/mcp/connectionStatus";
import { SettingsDataRow, SettingsStatus } from "@/features/settings/components/SettingsPage";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useMutationState } from "@/hooks/useMutationState";
import {
  accountsForGoogleService,
  GOOGLE_SERVICE_META
} from "@/features/settings/components/googleServices";

function needsSignIn(accounts: ReadonlyArray<GoogleAccount>, service: GoogleServiceId): boolean {
  return accounts.some((account) =>
    account.authorizations.some(
      (authorization) =>
        authorization.service === service &&
        // oxlint-disable-next-line arden/restricted-syntax -- Google OAuth authorization status, not MCP server status
        authorization.status === "needs_auth"
    )
  );
}

export function GoogleServiceRow({
  service,
  accounts,
  oauthConfigured,
  onManage
}: {
  service: GoogleServiceId;
  accounts: ReadonlyArray<GoogleAccount>;
  oauthConfigured: boolean;
  onManage: () => void;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const meta = GOOGLE_SERVICE_META[service];
  const bound = accountsForGoogleService(accounts, service);

  function connect(): void {
    void run(async () => {
      const result = await startGoogleOAuth(service);
      try {
        await openAuthorization(result.authorizationUrl);
      } catch (cause) {
        await cancelGoogleOAuth();
        throw cause;
      }
      onManage();
    });
  }

  const action = googleAction({ oauthConfigured, connected: bound.length });
  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug={meta.brand} label={meta.label} size={ICON.XL} />}
      title={meta.label}
      sub={error ?? meta.subtitle}
      cell={<GoogleServiceStatus accounts={bound} service={service} />}
      end={
        <ConnectionAction
          label={action}
          title={meta.label}
          disabled={busy}
          onClick={action === GOOGLE_ACTION.connect ? connect : onManage}
        />
      }
    />
  );
}

function GoogleServiceStatus({
  accounts,
  service
}: {
  accounts: ReadonlyArray<GoogleAccount>;
  service: GoogleServiceId;
}): JSX.Element {
  if (accounts.length === 0) return <SettingsStatus word="Not connected" />;
  if (needsSignIn(accounts, service)) return <SettingsStatus word="Needs sign-in" tone="warn" />;
  return (
    <SettingsStatus word={`${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`} />
  );
}

const GOOGLE_ACTION = { setUp: "Set up", connect: "Connect", manage: "Manage" } as const;
type GoogleAction = (typeof GOOGLE_ACTION)[keyof typeof GOOGLE_ACTION];

function googleAction({
  oauthConfigured,
  connected
}: {
  oauthConfigured: boolean;
  connected: number;
}): GoogleAction {
  if (!oauthConfigured) return "Set up";
  return connected > 0 ? "Manage" : "Connect";
}
