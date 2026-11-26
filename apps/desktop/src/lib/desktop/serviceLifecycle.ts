import { serviceBridge } from "@/lib/desktop/bridge";
import type { ServiceState as ServiceLifecycleState } from "../../../electron/ipc-payloads.cjs";
import { toError } from "@arden-hq/std/errors";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

export type {
  ServiceMigration,
  ServiceState as ServiceLifecycleState
} from "../../../electron/ipc-payloads.cjs";

export const DESKTOP_STREAM_FAILURE_KIND = {
  http: "http",
  transport: "transport",
  protocol: "protocol"
} as const;

export type DesktopStreamFailure =
  | { readonly kind: typeof DESKTOP_STREAM_FAILURE_KIND.transport; readonly message: string }
  | {
      readonly kind: typeof DESKTOP_STREAM_FAILURE_KIND.http;
      readonly status: number;
      readonly retryable: boolean;
      readonly message: string;
    }
  | { readonly kind: typeof DESKTOP_STREAM_FAILURE_KIND.protocol; readonly message: string };

export interface ServiceLifecycle {
  readonly getSnapshot: () => ServiceLifecycleState | undefined;
  readonly getError: () => Error | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

interface ServiceLifecycleBridge {
  readonly state: () => Promise<ServiceLifecycleState>;
  readonly onState: (listener: (state: ServiceLifecycleState) => void) => () => void;
}

function createServiceLifecycle({
  bridge
}: {
  readonly bridge: ServiceLifecycleBridge;
}): ServiceLifecycle {
  let snapshot: ServiceLifecycleState | undefined;
  let error: Error | undefined;
  let stop: (() => void) | undefined;
  let visit = 0;
  const listeners = new Set<() => void>();
  const accept = (next: ServiceLifecycleState): void => {
    if (snapshot !== undefined && next.revision <= snapshot.revision) return;
    snapshot = next;
    error = undefined;
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => snapshot,
    getError: () => error,
    subscribe: (listener) => {
      listeners.add(listener);
      if (stop === undefined) {
        const current = ++visit;
        const failed = (cause: unknown): void => {
          if (visit !== current || snapshot !== undefined) return;
          error = toError(cause);
          for (const notify of [...listeners]) notify();
        };
        try {
          stop = bridge.onState(accept);
          void bridge.state().then((next) => {
            if (visit === current) accept(next);
          }, failed);
        } catch (cause) {
          stop ??= () => {};
          failed(cause);
        }
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size !== 0) return;
        ++visit;
        stop?.();
        stop = undefined;
        snapshot = undefined;
        error = undefined;
      };
    }
  };
}

export const serviceLifecycle: ServiceLifecycle = createServiceLifecycle({
  bridge: {
    state: () => serviceBridge().state(),
    onState: (listener) => serviceBridge().onState(listener)
  }
});

export function openStreamsMayContinue(state: ServiceLifecycleState | undefined): boolean {
  return (
    state !== undefined &&
    !state.suspended &&
    (state.status === SERVICE_STATUS.ready || state.status === SERVICE_STATUS.draining)
  );
}

class ServiceUnavailableError extends Error {
  constructor(readonly state: ServiceLifecycleState) {
    super("Arden isn’t ready yet. Try again in a moment.");
    this.name = "ServiceUnavailableError";
  }
}

export function waitForServiceReady({
  signal,
  lifecycle = serviceLifecycle
}: {
  readonly signal: AbortSignal;
  readonly lifecycle?: ServiceLifecycle;
}): Promise<ServiceLifecycleState> {
  return new Promise((resolve, reject) => {
    let unsubscribe = (): void => {};
    let settled = false;
    const cleanup = (): void => {
      settled = true;
      unsubscribe();
      signal.removeEventListener("abort", abort);
    };
    const abort = (): void => {
      cleanup();
      reject(signal.reason);
    };
    const check = (): void => {
      const error = lifecycle.getError();
      if (error !== undefined) {
        cleanup();
        reject(error);
        return;
      }
      const state = lifecycle.getSnapshot();
      if (state === undefined || state.suspended) return;
      if (state.status === SERVICE_STATUS.ready) {
        cleanup();
        resolve(state);
      }
      if (state.status === SERVICE_STATUS.failed) {
        cleanup();
        reject(new ServiceUnavailableError(state));
      }
    };
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    unsubscribe = lifecycle.subscribe(check);
    if (settled) unsubscribe();
    check();
  });
}

export function serviceNotReady(lifecycle: ServiceLifecycle = serviceLifecycle): boolean {
  const state = lifecycle.getSnapshot();
  return (
    state !== undefined &&
    state.status !== SERVICE_STATUS.failed &&
    (state.status !== SERVICE_STATUS.ready || state.suspended)
  );
}

const pendingRetries = new Set<string>();

export function retryWhenServiceReady({
  key,
  retry,
  failed,
  lifecycle = serviceLifecycle
}: {
  readonly key: string;
  readonly retry: () => void;
  readonly failed: () => void;
  readonly lifecycle?: ServiceLifecycle;
}): void {
  if (pendingRetries.has(key)) return;
  pendingRetries.add(key);
  void waitForServiceReady({ signal: new AbortController().signal, lifecycle }).then(
    () => {
      pendingRetries.delete(key);
      retry();
    },
    () => {
      pendingRetries.delete(key);
      failed();
    }
  );
}
