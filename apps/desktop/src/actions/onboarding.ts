import { sleep } from "@arden-hq/std/sleep";
import { landWhereNothingIsOpen } from "@/actions/landing";
import { mainConversationId } from "@/actions/spaces/detail";
import { isApiStatus } from "@/api/core";
import { startOnboardingApi } from "@/api/sessions";
import { getState } from "@/stores";

export interface OnboardingSteps {
  readonly mainChat: () => Promise<string>;
  readonly start: (sessionId: string) => Promise<unknown>;
  readonly finish: () => void;
  readonly land: () => Promise<unknown>;
}

const STEPS: OnboardingSteps = {
  mainChat: mainConversationId,
  start: startOnboardingApi,
  finish: () => getState().setPref("onboarding", "done"),
  land: () => landWhereNothingIsOpen()
};

const KICKOFF_OUTCOME = {
  started: "started",
  retry: "retry",
  later: "later",
  stop: "stop"
} as const;
export type KickoffOutcome = (typeof KICKOFF_OUTCOME)[keyof typeof KICKOFF_OUTCOME];

function kickoffFailure(error: unknown): Exclude<KickoffOutcome, "started"> {
  if (isApiStatus(error, 409)) return "later";
  if (isApiStatus(error, 404)) return "stop";
  return "retry";
}

let starting: Promise<KickoffOutcome> | null = null;

export function startOnboardingInMain(steps: OnboardingSteps = STEPS): Promise<KickoffOutcome> {
  starting ??= onboardInMain(steps)
    .then(
      (): KickoffOutcome => "started",
      (error: unknown) => {
        console.warn("[arden] Getting started is waiting to start in Main", error);
        return kickoffFailure(error);
      }
    )
    .finally(() => {
      starting = null;
    });
  return starting;
}

async function onboardInMain(steps: OnboardingSteps): Promise<void> {
  await steps.start(await steps.mainChat());
  steps.finish();
  await steps.land();
}

const KICKOFF_RETRY_MS: readonly number[] = [2_000, 8_000, 30_000];

export async function kickoffWithRetry(
  signal: AbortSignal,
  steps: OnboardingSteps = STEPS,
  delays: readonly number[] = KICKOFF_RETRY_MS
): Promise<boolean> {
  let outcome = await startOnboardingInMain(steps);
  for (const delay of delays) {
    if (outcome === KICKOFF_OUTCOME.started) return true;
    if (outcome === KICKOFF_OUTCOME.stop) return false;
    const wait = outcome === KICKOFF_OUTCOME.later ? Math.max(...delays) : delay;
    const waited = await sleep(wait, signal).then(
      () => true,
      () => false
    );
    if (!waited) return false;
    outcome = await startOnboardingInMain(steps);
  }
  return outcome === KICKOFF_OUTCOME.started;
}
