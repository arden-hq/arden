import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import type { JSX } from "react";
import { BrandMark } from "@/components/brand/BrandMark";
import { ConnectionActions } from "@/features/settings/components/mcp/connectionStatus";
import { SettingsDataRow, SettingsStatus } from "@/features/settings/components/SettingsPage";
import {
  accountsForGoogleService,
  GOOGLE_SERVICE_META,
  startAndOpenGoogleOAuth
} from "@/features/settings/lib/googleSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";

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
  let action: "Set up" | "Connect" | "Manage" = "Set up";
  if (oauthConfigured) action = bound.length > 0 ? "Manage" : "Connect";

  let status: JSX.Element;
  if (bound.length === 0) status = <SettingsStatus word="Not connected" />;
  else if (needsSignIn(bound, service))
    status = <SettingsStatus word="Needs sign-in" tone="warn" />;
  else
    status = (
      <SettingsStatus word={`${bound.length} ${bound.length === 1 ? "account" : "accounts"}`} />
    );

  const act =
    action === "Connect"
      ? () =>
          void run(async () => {
            await startAndOpenGoogleOAuth(service);
            onManage();
          })
      : onManage;

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug={meta.brand} label={meta.label} size={ICON.XL} />}
      title={meta.label}
      sub={error ?? meta.subtitle}
      cell={status}
      end={
        <ConnectionActions
          title={meta.label}
          disabled={busy}
          action={action === "Manage" ? undefined : { label: action, run: act }}
          onManage={action === "Manage" ? onManage : undefined}
        />
      }
    />
  );
}
