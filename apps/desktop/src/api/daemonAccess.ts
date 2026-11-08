export type DaemonAccess =
  | { readonly status: "ready"; readonly serverUrl: string; readonly capability: string }
  | { readonly status: "unavailable"; readonly message: string };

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

/**
 * No redirects, no cookies. The cache mode stays the default: the daemon's
 * responses carry no validators, so nothing is reused, and any other mode
 * makes Chromium skip its preflight cache and preflight every request.
 */
export const DAEMON_FETCH_INIT = {
  redirect: "error",
  credentials: "omit"
} as const satisfies RequestInit;

/**
 * Event streams stay open, and Chromium allows six HTTP/1.1 sockets per pool,
 * so they must not share the API reads' pool. A pool is keyed by host, port
 * and credentials mode, so streams send credentials (the daemon sets no
 * cookies) and reads do not. Never split them by host name: `localhost`
 * reaches `[::1]` first, where another process can listen on the daemon's
 * port and collect the capability.
 */
export const DAEMON_STREAM_FETCH_INIT = {
  redirect: "error",
  credentials: "include"
} as const satisfies RequestInit;
