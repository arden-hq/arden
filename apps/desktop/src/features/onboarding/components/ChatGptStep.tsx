import "@/components/ui/setting-text.css";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { useStore } from "@/stores";
import { PrimaryAction, Swap } from "@/features/onboarding/components/FirstRunParts";
import { Text } from "@/components/layout/Text";
import { InlineError } from "@/components/ui/InlineError";
import { CODEX_AUTH_STATE } from "@/lib/desktop/bridgeValues";

const SLOT = {
  loading: "loading",
  idle: "idle",
  waiting: "waiting",
  connected: "connected",
  reset: "reset"
} as const;
type Slot = (typeof SLOT)[keyof typeof SLOT];

export function ChatGptStep(): React.JSX.Element {
  const { status, busy, signIn, cancelSignIn, changeConnection } = useCodexAccount();
  const setPref = useStore((s) => s.setPref);
  const [cancelled, setCancelled] = useState(false);
  const slot = slotOf(status, busy);
  const problem =
    (slot === SLOT.idle || slot === SLOT.reset) && !cancelled ? status?.message : undefined;

  return (
    <>
      <Text as="h1" size="display" tone="ink" wrap="balance">
        Connect your ChatGPT plan
      </Text>
      <Text size="body" tone="muted">
        Arden runs on the models in your plan.
      </Text>
      {slot === SLOT.connected && (
        <Swap swapKey="connected" className="first-run__status">
          <div className="settings-setting-title">ChatGPT</div>
          <div className="settings-setting-detail">{codexHint(status)}</div>
        </Swap>
      )}
      {problem !== undefined && <InlineError>{problem}</InlineError>}
      <div className="first-run__foot">
        <Swap swapKey={slot} className="first-run__slot">
          {slot === SLOT.idle && (
            <PrimaryAction
              disabled={status?.state === CODEX_AUTH_STATE.unavailable}
              onActivate={() => {
                setCancelled(false);
                void signIn();
              }}
            >
              Sign in
            </PrimaryAction>
          )}
          {slot === SLOT.reset && (
            <PrimaryAction onActivate={() => void changeConnection()}>
              Clear saved login
            </PrimaryAction>
          )}
          {slot === SLOT.waiting && (
            <>
              <Text size="label" tone="muted">
                Finish signing in in your browser.
              </Text>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCancelled(true);
                  cancelSignIn();
                }}
              >
                Cancel
              </Button>
            </>
          )}
          {slot === SLOT.connected && (
            <PrimaryAction onActivate={() => setPref("onboarding", "models")}>
              Continue
            </PrimaryAction>
          )}
        </Swap>
      </div>
    </>
  );
}

function slotOf(status: CodexAuthStatus | null, busy: boolean): Slot {
  if (status === null) return "loading";
  if (status.state === CODEX_AUTH_STATE.connected) return "connected";
  if (status.state === CODEX_AUTH_STATE.signingIn || busy) return "waiting";
  if (status.state === CODEX_AUTH_STATE.unavailable && status.canReset) return "reset";
  return "idle";
}
