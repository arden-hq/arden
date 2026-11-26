export const DAEMON_ACCESS_STATUS = { ready: "ready", unavailable: "unavailable" } as const;

export type DaemonAccess =
  | {
      readonly status: typeof DAEMON_ACCESS_STATUS.ready;
      readonly serverUrl: string;
      readonly capability: string;
    }
  | { readonly status: typeof DAEMON_ACCESS_STATUS.unavailable; readonly message: string };

export interface DaemonAccessBridge {
  readonly access: () => Promise<DaemonAccess>;
  readonly onState: (listener: () => void) => () => void;
}

export type DaemonFetch = (url: URL, init: RequestInit) => Promise<Response>;

const DAEMON_CAPABILITY_HEADER = "x-arden-local-capability";

export function createDaemonAccess(bridge: DaemonAccessBridge): () => Promise<DaemonAccess> {
  let current: Promise<DaemonAccess> | undefined;
  let watching = false;
  return () => {
    if (!watching) {
      watching = true;
      bridge.onState(() => {
        current = undefined;
      });
    }
    if (current !== undefined) return current;
    const asked = bridge.access();
    current = asked;
    asked.catch(() => {
      if (current === asked) current = undefined;
    });
    return asked;
  };
}

export function daemonUrl(serverUrl: string, path: string): URL {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new Error("API path must be relative to the local service");
  }
  const base = new URL(serverUrl);
  const target = new URL(path, base);
  if (target.origin !== base.origin)
    throw new Error("API path must stay on the local service origin");
  return target;
}

export function daemonHeaders(capability: string, body?: string): Record<string, string> {
  return body === undefined
    ? { [DAEMON_CAPABILITY_HEADER]: capability }
    : { [DAEMON_CAPABILITY_HEADER]: capability, "content-type": "application/json" };
}

export const DAEMON_FETCH_INIT: RequestInit = { redirect: "error", credentials: "omit" };

export const DAEMON_STREAM_FETCH_INIT: RequestInit = { redirect: "error", credentials: "include" };
