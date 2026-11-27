import "@/components/ui/setting-text.css";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { useStore } from "@/stores";
import { PrimaryAction, Swap } from "@/features/onboarding/components/FirstRunParts";
import { Text } from "@/components/layout/Text";
import { InlineError } from "@/components/ui/InlineError";

type Slot = "loading" | "idle" | "waiting" | "connected" | "reset";

export function ChatGptStep(): React.JSX.Element {
  const { status, busy, signIn, cancelSignIn, changeConnection } = useCodexAccount();
  const setPref = useStore((s) => s.setPref);
  const [cancelled, setCancelled] = useState(false);
  const slot = slotOf(status, busy);
  const problem = (slot === "idle" || slot === "reset") && !cancelled ? status?.message : undefined;

  return (
    <>
      <Text as="h1" size="display" tone="ink" wrap="balance">
        Connect your ChatGPT plan
      </Text>
      <Text size="body" tone="muted">
        Arden runs on the models in your plan.
      </Text>
      {slot === "connected" && (
        <Swap swapKey="connected" className="first-run__status">
          <div className="settings-setting-title">ChatGPT</div>
          <div className="settings-setting-detail">{codexHint(status)}</div>
        </Swap>
      )}
      {problem !== undefined && <InlineError>{problem}</InlineError>}
      <div className="first-run__foot">
        <Swap swapKey={slot} className="first-run__slot">
          {slot === "idle" && (
            <PrimaryAction
              disabled={status?.state === "unavailable"}
              onActivate={() => {
                setCancelled(false);
                void signIn();
              }}
            >
              Sign in
            </PrimaryAction>
          )}
          {slot === "reset" && (
            <PrimaryAction onActivate={() => void changeConnection()}>
              Clear saved login
            </PrimaryAction>
          )}
          {slot === "waiting" && (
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
          {slot === "connected" && (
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
  if (status.state === "connected") return "connected";
  if (status.state === "signing_in" || busy) return "waiting";
  if (status.state === "unavailable" && status.canReset) return "reset";
  return "idle";
}
