import type { DaemonClient } from "@/api/daemon";
import type { DaemonEvents } from "@/api/daemonEvents";

export type DaemonResponse = Awaited<ReturnType<DaemonClient["request"]>>;
export type DaemonStreamPayload = Parameters<Parameters<DaemonEvents["onData"]>[0]>[0];

type Bridge = Window["ardenDesktop"];

type TestBridge = {
  readonly [D in keyof Bridge]?: Bridge[D] extends (...args: never[]) => unknown
    ? Bridge[D]
    : Partial<Bridge[D]>;
};

export interface TestDesktop extends TestBridge {
  readonly api?: Partial<Pick<DaemonClient, "request" | "fetchBinary">>;
  readonly events?: Partial<DaemonEvents>;
}

let current: TestDesktop | undefined;

export function installDesktop(desktop: TestDesktop): void {
  current = desktop;
  Object.defineProperty(window, "ardenDesktop", {
    configurable: true,
    writable: true,
    value: desktop
  });
}

export function currentDesktop(): TestDesktop {
  return current ?? {};
}

export function removeDesktop(): void {
  current = undefined;
  Reflect.deleteProperty(window, "ardenDesktop");
}

export function captureDesktop(): () => void {
  const previous = current;
  return () => {
    if (previous === undefined) removeDesktop();
    else installDesktop(previous);
  };
}

export function useDesktop(desktop: TestDesktop): () => void {
  const restore = captureDesktop();
  installDesktop(desktop);
  return restore;
}

export function serveRequest(request: DaemonClient["request"]): void {
  const served = currentDesktop();
  installDesktop({ ...served, api: { ...served.api, request } });
}

export function servedRequest(): DaemonClient["request"] {
  const request = currentDesktop().api?.request;
  if (request === undefined) throw new Error("the test desktop serves no request handler");
  return request;
}

export function testDaemon(): DaemonClient {
  const served = currentDesktop();
  const part = <K extends keyof DaemonEvents>(key: K): DaemonEvents[K] => {
    const value = served.events?.[key];
    if (value === undefined) throw new Error(`the test desktop serves no events.${key}`);
    return value;
  };
  return {
    request: (request, signal) => {
      const serve = served.api?.request;
      if (serve === undefined)
        throw new Error(`the test desktop serves no request (${request.path})`);
      return serve(request, signal);
    },
    fetchBinary: (path) => {
      const serve = served.api?.fetchBinary;
      if (serve === undefined) throw new Error(`the test desktop serves no binary (${path})`);
      return serve(path);
    },
    events: {
      connectSession: (sessionId) => part("connectSession")(sessionId),
      connectAutomation: (afterSeq) => part("connectAutomation")(afterSeq),
      disconnect: (connectionId) => part("disconnect")(connectionId),
      onData: (callback) => part("onData")(callback)
    }
  };
}

export function reply(data: unknown): DaemonResponse {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    contentType: "application/json",
    data,
    text: ""
  };
}

export function failure(
  status: number,
  body: {
    readonly data?: unknown;
    readonly text?: string;
    readonly statusText?: string;
    readonly contentType?: string;
  } = {}
): DaemonResponse {
  return {
    ok: false,
    status,
    statusText: body.statusText ?? "Error",
    contentType: body.contentType ?? "application/json",
    data: body.data ?? null,
    text: body.text ?? ""
  };
}

export function streamFeed(): {
  readonly onData: DaemonEvents["onData"];
  readonly emit: (payload: DaemonStreamPayload) => void;
  readonly listening: () => boolean;
} {
  const listeners = new Set<(payload: DaemonStreamPayload) => void>();
  return {
    onData: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (payload) => {
      for (const listener of listeners) listener(payload);
    },
    listening: () => listeners.size > 0
  };
}
