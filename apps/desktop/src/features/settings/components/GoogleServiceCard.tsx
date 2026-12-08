import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import type { JSX } from "react";
import { BrandMark } from "@/components/brand/BrandMark";
import { ConnectionActions } from "@/features/settings/components/mcp/connectionStatus";
import { SettingsValue } from "@/components/layout/SettingsRows";
import { SettingsDataRow, SettingsStatus } from "@/features/settings/components/SettingsPage";
import {
  accountsForGoogleService,
  GOOGLE_SERVICE_META,
  startAndOpenGoogleOAuth
} from "@/actions/googleSetup";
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

function accountsLine(accounts: ReadonlyArray<GoogleAccount>): string | undefined {
  const [first] = accounts;
  if (first === undefined) return undefined;
  if (accounts.length === 1) return first.email;
  return `${first.email} and ${accounts.length - 1} more`;
}

export function GoogleServiceRow({
  service,
  accounts,
  oauthConfigured,
  eventsSummary,
  onManage
}: {
  service: GoogleServiceId;
  accounts: ReadonlyArray<GoogleAccount>;
  oauthConfigured: boolean;
  eventsSummary: string | undefined;
  onManage: () => void;
}): JSX.Element {
  const { busy, error, run } = useMutationState();
  const meta = GOOGLE_SERVICE_META[service];
  const bound = accountsForGoogleService(accounts, service);
  let action: "Set up" | "Connect" | "Manage" = "Set up";
  if (oauthConfigured) action = bound.length > 0 ? "Manage" : "Connect";

  let status: JSX.Element | undefined;
  if (needsSignIn(bound, service)) status = <SettingsStatus word="Needs sign-in" tone="warn" />;
  else if (bound.length > 0 && eventsSummary !== undefined)
    status = <SettingsValue>{eventsSummary}</SettingsValue>;

  const act =
    action === "Connect"
      ? () =>
          void run(async () => {
            await startAndOpenGoogleOAuth(service);
            onManage();
          })
      : onManage;

  const rowAction =
    action === "Manage"
      ? { onOpen: onManage }
      : {
          end: (
            <ConnectionActions
              title={meta.label}
              disabled={busy}
              action={{ label: action, run: act }}
            />
          )
        };

  return (
    <SettingsDataRow
      columns="connection"
      lead={<BrandMark slug={meta.brand} label={meta.label} size={ICON.XL} />}
      title={meta.label}
      sub={error ?? accountsLine(bound) ?? meta.subtitle}
      cell={status}
      {...rowAction}
    />
  );
}
