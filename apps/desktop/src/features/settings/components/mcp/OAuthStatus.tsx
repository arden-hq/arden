import { SettingsRows } from "@/components/layout/SettingsRows";
import type { McpServer } from "@arden-hq/protocol/mcp";
import { statusWord } from "@/domain/status/statusWord";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { LabeledField } from "@/components/ui/LabeledField";
import { SettingsSettingRow } from "@/features/settings/components/SettingsPage";

export function OAuthStatus({
  server,
  busy,
  onReauthenticate
}: {
  server: McpServer;
  busy: boolean;
  onReauthenticate: () => void;
}): React.JSX.Element {
  const connected = server.status === "connected";
  const status = statusWord(connected ? "connected" : "signedOut", {
    signedOut: "Sign in required"
  });
  const signInLabel = connected
    ? { key: "reauth", text: "Re-authenticate" }
    : { key: "signin", text: "Sign in" };

  return (
    <LabeledField label="Auth">
      {/* A Settings card of one row, so it stands as tall as the cards beside
          it and keeps their edges (list-row.css). */}
      <SettingsRows>
        <SettingsSettingRow
          title={status === null ? "OAuth" : `OAuth, ${status}`}
          detail={server.detail ?? undefined}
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
