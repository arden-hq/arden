import { SettingsRows } from "@/components/layout/SettingsRows";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow, SettingsSkeleton } from "@/features/settings/components/SettingsPage";
import { CODEX_AUTH_STATE } from "@/lib/desktop/bridgeValues";

export function CodexAccountSection(): React.JSX.Element {
  const { status, busy, changeConnection } = useCodexAccount();
  const state = status?.state;

  return (
    <Section label="ChatGPT account">
      <SettingsRows>
        <SettingsSettingRow
          title="ChatGPT"
          detail={codexHint(status)}
          control={
            status === null ? (
              <SettingsSkeleton width={80} />
            ) : (
              <Button
                variant={
                  state === CODEX_AUTH_STATE.connected || status.canReset ? "secondary" : "primary"
                }
                onClick={() => void changeConnection()}
                disabled={busy || (state === CODEX_AUTH_STATE.unavailable && !status.canReset)}
              >
                {codexAction(status, busy)}
              </Button>
            )
          }
        />
      </SettingsRows>
    </Section>
  );
}

function codexAction(status: CodexAuthStatus, busy: boolean): string {
  if (status.state === CODEX_AUTH_STATE.connected) return "Sign out";
  if (status.canReset) return "Clear saved login";
  return busy ? "Waiting…" : "Sign in";
}
