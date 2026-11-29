import { contextBridge, ipcRenderer, webUtils } from "electron";

const SURFACE_ARGUMENT = "--arden-ipc-surface=";
const argument = process.argv.find((value) => value.startsWith(SURFACE_ARGUMENT));
if (argument === undefined) throw new Error("This window was opened without its IPC surface");

type BridgeSpec = readonly [kind: string, channel: string, arity?: number];
interface SurfacePayload {
  readonly name: string;
  readonly flat: boolean;
  readonly domains: Readonly<Record<string, Readonly<Record<string, BridgeSpec>>>>;
}

const surface = JSON.parse(argument.slice(SURFACE_ARGUMENT.length)) as SurfacePayload;

const invokeMethod =
  (channel: string, arity: number | undefined) =>
  (...args: unknown[]): Promise<unknown> =>
    ipcRenderer.invoke(channel, ...args.slice(0, arity));

const sendMethod =
  (channel: string, arity: number | undefined) =>
  (...args: unknown[]): void => {
    ipcRenderer.send(channel, ...args.slice(0, arity));
  };

const eventMethod =
  (channel: string) =>
  (callback: (...payload: unknown[]) => void): (() => void) => {
    const listener = (_event: unknown, ...payload: unknown[]): void => callback(...payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.off(channel, listener);
  };

const BRIDGE_BY_KIND: Readonly<
  Record<string, (channel: string, arity: number | undefined) => unknown>
> = Object.freeze({
  invoke: invokeMethod,
  send: sendMethod,
  event: eventMethod
});

const bridgeMethod = ([kind, channel, arity]: BridgeSpec): unknown =>
  (Object.hasOwn(BRIDGE_BY_KIND, kind) ? (BRIDGE_BY_KIND[kind] ?? eventMethod) : eventMethod)(
    channel,
    arity
  );

const domains = Object.entries(surface.domains).map(
  ([domain, methods]) =>
    [
      domain,
      Object.fromEntries(Object.entries(methods).map(([name, spec]) => [name, bridgeMethod(spec)]))
    ] as const
);

contextBridge.exposeInMainWorld(surface.name, {
  version: () => process.versions.electron,
  ...(surface.flat
    ? Object.assign({}, ...domains.map(([, methods]) => methods))
    : {
        pathForFile: (file: File): string => webUtils.getPathForFile(file),
        ...Object.fromEntries(domains)
      })
});
