import { SettingsRows } from "@/components/layout/SettingsRows";
import { useCopy } from "@/hooks/useCopy";
import { useState, type JSX, type ReactNode } from "react";
import { mcpOAuthRedirectUri, type McpPreset } from "@arden-hq/protocol/mcp";
import { installMcpPreset, startMcpOAuth } from "@/api/mcp";
import { Button } from "@/components/ui/Button";
import { mcpBridge } from "@/lib/desktop/bridge";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import { useCachedRead } from "@/hooks/useCachedRead";
import type { McpClientImportReceipt } from "@/features/settings/lib/mcpSetup";
import { useMutationState } from "@/hooks/useMutationState";
import { CardBlock, Section } from "@/components/layout/Layout";
import { SettingsError, SettingsSettingRow } from "../SettingsPage";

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
  const appId = preset.id === "github" ? "github" : "slack";
  const title = preset.title;
  const read = useCachedRead(`${title} app`, () => mcpBridge().clientState(appId));
  const source = read.value?.source;
  const { busy, error, run } = useMutationState();
  const failure =
    error ??
    (read.error === null
      ? undefined
      : "App credentials couldn’t be read. Restart Arden and try again.");
  const connect = async (): Promise<void> => {
    const installed = await installMcpPreset(preset.id);
    const server = installed.servers[0];
    if (server === undefined) throw new Error(`${title} didn’t install. Try connecting again.`);
    const authorization = await startMcpOAuth(server.name);
    await onChanged();
    if (authorization.authorizationUrl !== null)
      await openAuthorization(authorization.authorizationUrl);
  };
  const importClient = (): void => {
    void run(async () => {
      const receipt = await mcpBridge().importClient(appId);
      if (receipt.status === "failed") {
        throw new Error(importFailure(receipt.reason, title));
      }
      if (receipt.status === "cancelled") return;
      await read.refresh();
      await onChanged();
      await connect();
    });
  };
  const copyManifest = (): void => {
    void run(async () => {
      if (preset.auth.type !== "oauth") return;
      const written = await copy(
        JSON.stringify(
          {
            display_information: {
              name: "Arden",
              description: "Connect Arden to your Slack workspace"
            },
            features: {
              bot_user: {
                display_name: "Arden",
                always_online: false
              }
            },
            oauth_config: {
              redirect_urls: [mcpOAuthRedirectUri],
              scopes: {
                bot: ["users:read"],
                user: preset.auth.scopes
              }
            },
            settings: {
              org_deploy_enabled: false,
              socket_mode_enabled: false,
              token_rotation_enabled: false
            }
          },
          null,
          2
        )
      );
      if (!written) throw new Error("The manifest couldn’t be copied. Try again.");
    });
  };
  return (
    <>
      {failure !== undefined && (
        <SettingsError
          title="Setup needs attention"
          message={failure}
          onRetry={() => void read.refresh()}
        />
      )}
      {children(
        <Button
          size="sm"
          disabled={busy || source === undefined}
          onClick={() => {
            if (source === "missing") {
              setAdvancedOpen(true);
              return;
            }
            void run(connect);
          }}
        >
          {busy ? "Signing in…" : signInAction(source)}
        </Button>
      )}
      <Section
        label="Advanced"
        meta="Custom app and credentials"
        fold={{ open: advancedOpen, onOpenChange: setAdvancedOpen }}
      >
        <SettingsRows>
          <SettingsSettingRow
            title={appTitle(source, title)}
            detail={appDetail(source, title)}
            control={
              <div className="flex flex-wrap gap-2">
                {hasAccount && (source === "arden" || source === "custom") && (
                  <Button size="sm" disabled={busy} onClick={() => void run(connect)}>
                    Sign in again
                  </Button>
                )}
                <Button size="sm" disabled={busy || source === undefined} onClick={importClient}>
                  {busy ? "Setting up…" : appAction(source)}
                </Button>
              </div>
            }
          />
          <CardBlock>
            <p className="m-0">
              {appId === "github"
                ? "Create a GitHub App with read access to Contents, Issues, Pull requests, Actions, Checks and Commit statuses. Disable webhooks, add this callback URL, then install it on the repositories Arden should read."
                : "Create an app from this manifest, or paste it over the app you already made. Slack will not install an app that has no bot user."}
            </p>
            {appId === "github" && <pre className="m-0 overflow-x-auto">{mcpOAuthRedirectUri}</pre>}
            <div className="flex flex-wrap gap-2">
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
            </div>
            <p className="m-0">
              {appId === "github"
                ? "Copy the Client ID from General and create a Client Secret under Credentials."
                : "Copy the Client ID and Client Secret from Basic Information."}{" "}
              Save them in a JSON file:
            </p>
            <pre className="m-0 overflow-x-auto">
              {'{ "clientId": "YOUR_CLIENT_ID", "clientSecret": "YOUR_CLIENT_SECRET" }'}
            </pre>
            <p className="m-0">Import the file above. Arden will open {title} to sign in.</p>
          </CardBlock>
          {advanced}
        </SettingsRows>
      </Section>
    </>
  );
}

function signInAction(source: "missing" | "arden" | "custom" | undefined): string {
  return source === "missing" ? "Set up app" : "Sign in";
}

function appTitle(source: "missing" | "arden" | "custom" | undefined, title: string): string {
  switch (source) {
    case "custom":
      return `Your ${title} app`;
    case "arden":
      return `Arden’s ${title} app`;
    case "missing":
    case undefined:
      return `${title} app`;
  }
}
function appDetail(
  source: "missing" | "arden" | "custom" | undefined,
  title: string
): string | undefined {
  switch (source) {
    case undefined:
      return "Checking app credentials…";
    case "missing":
      return `This version of Arden is missing its ${title} connection. Update Arden and try again.`;
    case "custom":
      return "Credentials saved";
    case "arden":
      return undefined;
  }
}
function appAction(source: "missing" | "arden" | "custom" | undefined): string {
  return source === "custom" ? "Replace app" : "Use your own app";
}

function importFailure(
  reason: Extract<McpClientImportReceipt, { status: "failed" }>["reason"],
  title: string
): string {
  switch (reason) {
    case "invalid_file":
      return `Choose a JSON file with "clientId" and "clientSecret" from your ${title} app.`;
    case "storage":
      return "App credentials couldn’t be saved. Restart Arden and try again.";
  }
}
