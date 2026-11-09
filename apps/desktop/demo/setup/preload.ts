import "@/app/workspaceRoutes";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";

GlobalRegistrator.register({ url: "http://localhost" });

if (document.compatMode === undefined)
  Object.defineProperty(document, "compatMode", { configurable: true, value: "CSS1Compat" });

if (!Element.prototype.getAnimations)
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });

const { testDaemon } = await import("./desktop");
const abortion = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
const client = {
  request: (request: { readonly path: string }, signal?: AbortSignal) => {
    if (signal === undefined) return testDaemon().request(request);
    if (signal.aborted) return Promise.reject(signal.reason);
    return Promise.race([testDaemon().request(request, signal), abortion(signal)]);
  },
  fetchBinary: (path: string) => testDaemon().fetchBinary(path),
  events: {
    connectSession: (sessionId: string) => testDaemon().events.connectSession(sessionId),
    connectAutomation: (afterSeq?: number) => testDaemon().events.connectAutomation(afterSeq),
    disconnect: (connectionId: string) => testDaemon().events.disconnect(connectionId),
    onData: (callback: Parameters<ReturnType<typeof testDaemon>["events"]["onData"]>[0]) =>
      testDaemon().events.onData(callback)
  }
};
void mock.module("@/api/daemon", () => ({ daemonClient: () => client }));

import manifest from "../../package.json" with { type: "json" };
Object.assign(globalThis, { __APP_VERSION__: manifest.version });

await import("@/app/serverEffects");

await import("@/app/markdownFences");
const { markdownReady } = await import("@/components/ui/markdownReady");
await markdownReady;
