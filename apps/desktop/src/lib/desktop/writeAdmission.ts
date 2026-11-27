import {
  serviceLifecycle,
  type ServiceLifecycle,
  type ServiceLifecycleState
} from "@/lib/desktop/serviceLifecycle";

type WriteAdmission = "send" | "wait";

function writeAdmission(state: ServiceLifecycleState | undefined): WriteAdmission {
  if (state === undefined || state.suspended) return "wait";
  switch (state.status) {
    case "ready":
    case "failed":
    case "stopped":
      return "send";
    case "starting":
    case "draining":
    case "restarting":
      return "wait";
  }
}

export function admitWrite({
  signal,
  lifecycle = serviceLifecycle
}: {
  readonly signal?: AbortSignal | undefined;
  readonly lifecycle?: ServiceLifecycle;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let unsubscribe = (): void => {};
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      unsubscribe();
      signal?.removeEventListener("abort", abort);
      settle();
    };
    const abort = (): void => finish(() => reject(signal?.reason));
    const check = (): void => {
      if (lifecycle.getError() !== undefined) finish(resolve);
      else if (writeAdmission(lifecycle.getSnapshot()) === "send") finish(resolve);
    };
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    unsubscribe = lifecycle.subscribe(check);
    if (settled) unsubscribe();
    else check();
  });
}
