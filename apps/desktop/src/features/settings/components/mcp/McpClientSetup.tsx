import { mcpOAuthRedirectUri, type McpPreset } from "@arden-hq/protocol/mcp";
import { useState, type JSX, type ReactNode } from "react";
import { CardBlock, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { SettingsError, SettingsSettingRow } from "@/features/settings/components/SettingsPage";
import {
  mcpClientImportError,
  startPresetOAuth,
  type McpClientApp,
  type McpClientImportReceipt
} from "@/features/settings/lib/mcpSetup";
import { useQuery } from "@tanstack/react-query";
import { useCopy } from "@/hooks/useCopy";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { mcpBridge } from "@/lib/desktop/bridge";
import { openAuthorization } from "@/lib/desktop/openAuthorization";

type ClientSource = "arden" | "custom" | "missing";

export function McpClientSetup({
  preset,
  onChanged,
  hasAccount,
  children,
  advanced
}: {
  readonly preset: McpPreset;
  readonly onChanged: () => Promise<void>;
  readonly hasAccount: boolean;
  readonly children: (signIn: ReactNode) => ReactNode;
  readonly advanced?: ReactNode;
}): JSX.Element {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copied, copy] = useCopy();
  const appId: McpClientApp = preset.id === "github" ? "github" : "slack";
  const { title } = preset;
  const read = useQuery(
    {
      queryKey: ["mcp-client-state", appId, title],
      queryFn: () => mcpBridge().clientState(appId)
    },
    queryClient
  );
  const source: ClientSource | undefined = read.data?.source;
  const { busy, error, run } = useMutationState();
  const failure =
    error ??
    (read.error === null
      ? undefined
      : "App credentials couldn’t be read. Restart Arden and try again.");

  const connect = () =>
    startPresetOAuth(preset.id, [], `${title} didn’t install. Try connecting again.`, onChanged);

  const importClient = () =>
    void run(async () => {
      const receipt: McpClientImportReceipt = await mcpBridge().importClient(appId);
      if (receipt.status === "failed") throw new Error(mcpClientImportError(receipt.reason, title));
      if (receipt.status === "cancelled") return;
      await read.refetch();
      await onChanged();
      await connect();
    });

  const copyManifest = () =>
    void run(async () => {
      if (preset.auth.type !== "oauth") return;
      const manifest = {
        display_information: {
          name: "Arden",
          description: "Connect Arden to your Slack workspace"
        },
        features: { bot_user: { display_name: "Arden", always_online: false } },
        oauth_config: {
          redirect_urls: [mcpOAuthRedirectUri],
          scopes: { bot: ["users:read"], user: preset.auth.scopes }
        },
        settings: {
          org_deploy_enabled: false,
          socket_mode_enabled: false,
          token_rotation_enabled: false
        }
      };
      if (!(await copy(JSON.stringify(manifest, null, 2))))
        throw new Error("The manifest couldn’t be copied. Try again.");
    });

  let appTitle = `${title} app`;
  if (source === "custom") appTitle = `Your ${title} app`;
  else if (source === "arden") appTitle = `Arden’s ${title} app`;

  let appDetail: string | undefined;
  if (source === undefined) appDetail = "Checking app credentials…";
  else if (source === "missing")
    appDetail = `This version of Arden is missing its ${title} connection. Update Arden and try again.`;
  else if (source === "custom") appDetail = "Credentials saved";

  const signInLabel = source === "missing" ? "Set up app" : "Sign in";
  const appActionLabel = source === "custom" ? "Replace app" : "Use your own app";

  return (
    <>
      {failure !== undefined && (
        <SettingsError
          title="Setup needs attention"
          message={failure}
          onRetry={() => void read.refetch()}
        />
      )}
      {children(
        <Button
          size="sm"
          disabled={busy || source === undefined}
          onClick={() => {
            if (source === "missing") setAdvancedOpen(true);
            else void run(connect);
          }}
        >
          {busy ? "Signing in…" : signInLabel}
        </Button>
      )}
      <Section
        label="Advanced"
        meta="Custom app and credentials"
        fold={{ open: advancedOpen, onOpenChange: setAdvancedOpen }}
      >
        <SettingsRows>
          <SettingsSettingRow
            title={appTitle}
            detail={appDetail}
            control={
              <Stack row>
                {hasAccount && (source === "arden" || source === "custom") && (
                  <Button size="sm" disabled={busy} onClick={() => void run(connect)}>
                    Sign in again
                  </Button>
                )}
                <Button size="sm" disabled={busy || source === undefined} onClick={importClient}>
                  {busy ? "Setting up…" : appActionLabel}
                </Button>
              </Stack>
            }
          />
          <CardBlock>
            <p>
              {appId === "github"
                ? "Create a GitHub App with read access to Contents, Issues, Pull requests, Actions, Checks and Commit statuses. Disable webhooks, add this callback URL, then install it on the repositories Arden should read."
                : "Create an app from this manifest, or paste it over the app you already made. Slack will not install an app that has no bot user."}
            </p>
            {appId === "github" && <pre className="overflow-x-auto">{mcpOAuthRedirectUri}</pre>}
            <Stack row>
              {appId === "slack" && (
                <Button size="sm" variant="quiet" disabled={busy} onClick={copyManifest}>
                  {copied ? "Copied" : "Copy app manifest"}
                </Button>
              )}
              <Button
                size="sm"
                variant="quiet"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    openAuthorization(
                      appId === "github"
                        ? "https://github.com/settings/apps"
                        : "https://api.slack.com/apps"
                    )
                  )
                }
              >
                Open {title} apps
              </Button>
            </Stack>
            <p>
              {appId === "github"
                ? "Copy the Client ID from General and create a Client Secret under Credentials."
                : "Copy the Client ID and Client Secret from Basic Information."}{" "}
              Save them in a JSON file:
            </p>
            <pre className="overflow-x-auto">
              {'{ "clientId": "YOUR_CLIENT_ID", "clientSecret": "YOUR_CLIENT_SECRET" }'}
            </pre>
            <p>Import the file above. Arden will open {title} to sign in.</p>
          </CardBlock>
          {advanced}
        </SettingsRows>
      </Section>
    </>
  );
}
