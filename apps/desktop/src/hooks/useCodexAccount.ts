import { useState } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { codexBridge } from "@/lib/desktop/bridge";
import { fetchServerConfig } from "@/actions/server";
import { useSubscription } from "@/lib/react/useSubscription";
import { CODEX_AUTH_STATE } from "@/lib/desktop/bridgeValues";

const CONNECT_FAILED: CodexAuthStatus = {
  state: "disconnected",
  message: "Couldn’t connect your ChatGPT account. Try again."
};

export interface CodexAccount {
  readonly status: CodexAuthStatus | null;
  readonly busy: boolean;
  readonly changeConnection: () => Promise<void>;
  readonly signIn: () => Promise<void>;
  readonly cancelSignIn: () => void;
}

export function useCodexAccount(): CodexAccount {
  const bridge = codexBridge();
  const [status, setStatus] = useState<CodexAuthStatus | null>(null);
  const mutation = useMutationState();

  useSubscription(() => {
    let disposed = false;
    const unsubscribe = bridge.onStatus((next) => {
      if (!disposed) setStatus(next);
    });
    void bridge.status().then((next) => {
      if (!disposed) setStatus(next);
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [bridge]);

  const state = status?.state;
  const busy = mutation.busy || state === CODEX_AUTH_STATE.signingIn || status === null;

  async function run(action: () => Promise<CodexAuthStatus>): Promise<void> {
    await mutation.run(
      async () => {
        setStatus(await action());
        await fetchServerConfig();
      },
      { onError: () => setStatus(CONNECT_FAILED) }
    );
  }

  return {
    status,
    busy,
    changeConnection: async () => {
      if (busy || (state === CODEX_AUTH_STATE.unavailable && !status?.canReset)) return;
      await run(() =>
        state === CODEX_AUTH_STATE.connected || status?.canReset
          ? bridge.signOut()
          : bridge.signIn()
      );
    },
    signIn: async () => {
      if (busy || state === CODEX_AUTH_STATE.connected || state === CODEX_AUTH_STATE.unavailable)
        return;
      await run(() => bridge.signIn());
    },
    cancelSignIn: () => {
      void bridge.signOut();
    }
  };
}

export function codexHint(status: CodexAuthStatus | null): string {
  if (status === null) return "";
  if (status.state === CODEX_AUTH_STATE.connected)
    return "Connected. Your sign-in is stored on this Mac.";
  if (status.state === CODEX_AUTH_STATE.signingIn) return "Finish signing in in your browser.";
  return status.message ?? "Sign in to use the models in your plan.";
}
