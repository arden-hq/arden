import { useEffect } from "react";
import { kickoffWithRetry } from "@/actions/onboarding";
import { useStore } from "@/stores";

export function useOnboardingKickoff(): void {
  const pending = useStore((s) => s.prefs.onboarding === "kickoff");
  const connected = useStore((s) => s.connected);
  useEffect(() => {
    if (!pending || !connected) return;
    const stop = new AbortController();
    void kickoffWithRetry(stop.signal);
    return () => stop.abort();
  }, [pending, connected]);
}
