import { expect, test } from "bun:test";
import { ApiError } from "@/api/core";
import {
  kickoffWithRetry,
  retryOnboardingInMain,
  startOnboardingInMain,
  type OnboardingSteps
} from "@/actions/onboarding";

function recorder(
  mainChat: () => Promise<string>,
  options: { readonly userMovedAway?: () => boolean } = {}
) {
  const started: string[] = [];
  const seen = { started, finished: 0, landed: 0, gaveUp: 0 };
  const steps: OnboardingSteps = {
    mainChat,
    start: (sessionId) => {
      seen.started.push(sessionId);
      return Promise.resolve();
    },
    finish: () => {
      seen.finished += 1;
    },
    land: () => {
      seen.landed += 1;
      return Promise.resolve();
    },
    ...(options.userMovedAway === undefined ? {} : { userMovedAway: options.userMovedAway }),
    giveUp: () => {
      seen.gaveUp += 1;
      return Promise.resolve();
    }
  };
  return { seen, steps };
}

test("Getting started starts once, in Main's own chat, and then opens Main", async () => {
  const { seen, steps } = recorder(() => Promise.resolve("main-chat"));
  await Promise.all([startOnboardingInMain(steps), startOnboardingInMain(steps)]);
  expect(seen).toEqual({ started: ["main-chat"], finished: 1, landed: 1, gaveUp: 0 });
});

test("when Main cannot be read, the kickoff stays pending and starts on a later try", async () => {
  let ready = false;
  const { seen, steps } = recorder(() =>
    ready ? Promise.resolve("main-chat") : Promise.reject(new Error("Could not load Main"))
  );
  expect(await startOnboardingInMain(steps)).toBe("retry");
  expect(seen).toEqual({ started: [], finished: 0, landed: 0, gaveUp: 0 });
  ready = true;
  expect(await startOnboardingInMain(steps)).toBe("started");
  expect(seen).toEqual({ started: ["main-chat"], finished: 1, landed: 1, gaveUp: 0 });
});

test("a kickoff that fails while connected retries, then gives up instead of stalling forever", async () => {
  let failures = 2;
  const { seen, steps } = recorder(() =>
    failures-- > 0 ? Promise.reject(new Error("Main is busy")) : Promise.resolve("main-chat")
  );
  expect(await kickoffWithRetry(new AbortController().signal, steps, [0, 0, 0])).toBe(true);
  expect(seen.started).toEqual(["main-chat"]);
  expect(seen.gaveUp).toBe(0);

  const never = recorder(() => Promise.reject(new Error("down")));
  expect(await kickoffWithRetry(new AbortController().signal, never.steps, [0, 0])).toBe(false);
  expect(never.seen.gaveUp).toBe(1);
});

test("an aborted kickoff retry does not give up so reconnect can retry", async () => {
  const controller = new AbortController();
  const failing = recorder(() => Promise.reject(new Error("offline")));
  const pending = kickoffWithRetry(controller.signal, failing.steps, [500]);
  controller.abort();
  expect(await pending).toBe(false);
  expect(failing.seen.gaveUp).toBe(0);
});

test("a server error or lost connection retries, a busy chat retries later, a missing chat stops and gives up", async () => {
  const failing = (error: unknown) => recorder(() => Promise.reject(error)).steps;
  expect(await startOnboardingInMain(failing(new ApiError({ status: 500 })))).toBe("retry");
  expect(await startOnboardingInMain(failing(new TypeError("Failed to fetch")))).toBe("retry");
  expect(await startOnboardingInMain(failing(new ApiError({ status: 409 })))).toBe("later");
  expect(await startOnboardingInMain(failing(new ApiError({ status: 404 })))).toBe("stop");
  let reads = 0;
  const missing = recorder(() => {
    reads += 1;
    return Promise.reject(new ApiError({ status: 404 }));
  });
  expect(await kickoffWithRetry(new AbortController().signal, missing.steps, [0, 0])).toBe(false);
  expect(reads).toBe(1);
  expect(missing.seen.gaveUp).toBe(1);
});

test("kickoff yields when the user navigates elsewhere before it starts", async () => {
  const moved = recorder(() => Promise.resolve("main-chat"), { userMovedAway: () => true });
  expect(await startOnboardingInMain(moved.steps)).toBe("started");
  expect(moved.seen).toEqual({ started: [], finished: 1, landed: 0, gaveUp: 0 });
});

test("explicit retry starts Getting started even after landing in Main", async () => {
  const afterGiveUp = recorder(() => Promise.resolve("main-chat"), { userMovedAway: () => true });
  expect(await retryOnboardingInMain(afterGiveUp.steps)).toBe("started");
  expect(afterGiveUp.seen).toEqual({ started: ["main-chat"], finished: 1, landed: 1, gaveUp: 0 });
});
