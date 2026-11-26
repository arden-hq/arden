import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { kickoffWithRetry } from "@/actions/onboarding";
import { useStore } from "@/stores";
import { ONBOARDING_STEP } from "@/stores/pref-types";

export function useOnboardingKickoff(): void {
  const pending = useStore((s) => s.prefs.onboarding === ONBOARDING_STEP.kickoff);
  const connected = useStore((s) => s.connected);
  useAsyncWork(
    (signal) => (pending && connected ? kickoffWithRetry(signal) : undefined),
    [pending, connected]
  );
}
