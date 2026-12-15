import { sleep } from "@arden-hq/std/sleep";
import { landWhereNothingIsOpen } from "@/actions/landing";
import { mainConversationId } from "@/actions/spaces/detail";
import { isApiStatus } from "@/api/core";
import { startOnboardingApi } from "@/api/sessions";
import { selectRoute } from "@/lib/shell/route";
import { showNotice } from "@/lib/toast/toast";
import { getState } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";

export interface OnboardingSteps {
  readonly mainChat: () => Promise<string>;
  readonly start: (sessionId: string) => Promise<unknown>;
  readonly finish: () => void;
  readonly land: () => Promise<unknown>;
  readonly userMovedAway?: () => boolean;
  readonly giveUp?: () => Promise<unknown>;
}

const finishOnboardingPref = () => getState().setPref("onboarding", "done");

const userNavigatedElsewhere = (): boolean => {
  const state = getState();
  if (state.workspace !== null) return true;
  const route = selectRoute(state);
  if (route.workspace === "home") return false;
  if (route.workspace === "space") {
    const mainId = selectMainSpaceId(state);
    return mainId !== null && route.spaceKey !== mainId;
  }
  return true;
};

const STEPS: OnboardingSteps = {
  mainChat: mainConversationId,
  start: startOnboardingApi,
  finish: finishOnboardingPref,
  land: () => landWhereNothingIsOpen(),
  userMovedAway: userNavigatedElsewhere,
  giveUp: async () => {
    finishOnboardingPref();
    await landWhereNothingIsOpen();
    showNotice(
      {
        title: "Getting started couldn’t open",
        detail: "Start chatting in Main, or retry the opener.",
        action: {
          label: "Retry",
          onClick: () => {
            void retryOnboardingInMain();
          }
        }
      },
      "onboarding-kickoff-failed"
    );
  }
};

export type KickoffOutcome = "started" | "retry" | "later" | "stop";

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

export function retryOnboardingInMain(steps: OnboardingSteps = STEPS): Promise<KickoffOutcome> {
  return startOnboardingInMain({ ...steps, userMovedAway: () => false });
}

async function onboardInMain(steps: OnboardingSteps): Promise<void> {
  if (steps.userMovedAway?.()) {
    steps.finish();
    return;
  }
  const sessionId = await steps.mainChat();
  if (steps.userMovedAway?.()) {
    steps.finish();
    return;
  }
  await steps.start(sessionId);
  steps.finish();
  if (!steps.userMovedAway?.()) {
    await steps.land();
  }
}

const KICKOFF_RETRY_MS: readonly number[] = [2_000, 8_000, 30_000];

export async function kickoffWithRetry(
  signal: AbortSignal,
  steps: OnboardingSteps = STEPS,
  delays: readonly number[] = KICKOFF_RETRY_MS
): Promise<boolean> {
  let outcome = await startOnboardingInMain(steps);
  for (const delay of delays) {
    if (outcome === "started") return true;
    if (outcome === "stop") {
      if (!signal.aborted) await steps.giveUp?.();
      return false;
    }
    const wait = outcome === "later" ? Math.max(...delays) : delay;
    const waited = await sleep(wait, signal).then(
      () => true,
      () => false
    );
    if (!waited) return false;
    outcome = await startOnboardingInMain(steps);
  }
  if (outcome === "started") return true;
  if (!signal.aborted) await steps.giveUp?.();
  return false;
}
