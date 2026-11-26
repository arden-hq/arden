import {
  serviceLifecycle,
  type ServiceLifecycle,
  type ServiceLifecycleState
} from "@/lib/desktop/serviceLifecycle";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

const WRITE_ADMISSION = { send: "send", wait: "wait" } as const;
type WriteAdmission = (typeof WRITE_ADMISSION)[keyof typeof WRITE_ADMISSION];

function writeAdmission(state: ServiceLifecycleState | undefined): WriteAdmission {
  if (state === undefined || state.suspended) return WRITE_ADMISSION.wait;
  switch (state.status) {
    case SERVICE_STATUS.ready:
    case SERVICE_STATUS.failed:
    case SERVICE_STATUS.stopped:
      return WRITE_ADMISSION.send;
    case SERVICE_STATUS.starting:
    case SERVICE_STATUS.draining:
    case SERVICE_STATUS.restarting:
      return WRITE_ADMISSION.wait;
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
      else if (writeAdmission(lifecycle.getSnapshot()) === WRITE_ADMISSION.send) finish(resolve);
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
