import { SettingsRows } from "@/components/layout/SettingsRows";
import type { McpServer } from "@arden-hq/protocol/mcp";
import { statusWord } from "@/domain/status/statusWord";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { LabeledField } from "@/components/ui/LabeledField";
import { SettingsSettingRow } from "@/features/settings/components/SettingsPage";
import { serverDetailText } from "@/features/settings/lib/mcpSetup";
import { MCP_CONNECTION_STATUS } from "@/lib/protocolValues/mcp";

export function OAuthStatus({
  server,
  busy,
  onReauthenticate
}: {
  server: McpServer;
  busy: boolean;
  onReauthenticate: () => void;
}): React.JSX.Element {
  const connected = server.status === MCP_CONNECTION_STATUS.connected;
  const status = statusWord(connected ? "connected" : "signedOut", {
    signedOut: "Sign in required"
  });
  const signInLabel = connected
    ? { key: "reauth", text: "Re-authenticate" }
    : { key: "signin", text: "Sign in" };

  return (
    <LabeledField label="Auth">
      <SettingsRows>
        <SettingsSettingRow
          title={status === null ? "OAuth" : `OAuth, ${status}`}
          detail={serverDetailText(server)}
          control={
            <Button size="sm" onClick={onReauthenticate} disabled={busy}>
              <BlurSwap swapKey={busy ? "busy" : signInLabel.key}>
                {busy ? "…" : signInLabel.text}
              </BlurSwap>
            </Button>
          }
        />
      </SettingsRows>
    </LabeledField>
  );
}
