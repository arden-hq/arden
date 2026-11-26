const { contextBridge, ipcRenderer, webUtils } = require("electron");

const SURFACE_ARGUMENT = "--arden-ipc-surface=";
const argument = process.argv.find((value) => value.startsWith(SURFACE_ARGUMENT));
if (argument === undefined) throw new Error("This window was opened without its IPC surface");
const surface = JSON.parse(argument.slice(SURFACE_ARGUMENT.length));

/** @param {string} channel @param {number | undefined} arity */
const invokeMethod =
  (channel, arity) =>
  (/** @type {unknown[]} */ ...args) =>
    ipcRenderer.invoke(channel, ...args.slice(0, arity));
/** @param {string} channel @param {number | undefined} arity */
const sendMethod =
  (channel, arity) =>
  (/** @type {unknown[]} */ ...args) =>
    ipcRenderer.send(channel, ...args.slice(0, arity));
/** @param {string} channel */
const eventMethod =
  (channel) =>
  /** @param {(...payload: unknown[]) => void} callback */
  (callback) => {
    /** @param {unknown} _event @param {unknown[]} payload */
    const listener = (_event, ...payload) => callback(...payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.off(channel, listener);
  };
/** @type {Readonly<Record<string, (channel: string, arity: number | undefined) => unknown>>} */
const BRIDGE_BY_KIND = Object.freeze({
  invoke: invokeMethod,
  send: sendMethod,
  event: eventMethod
});

/** @param {[kind: string, channel: string, arity?: number]} spec */
const bridgeMethod = ([kind, channel, arity]) =>
  (Object.hasOwn(BRIDGE_BY_KIND, kind) ? BRIDGE_BY_KIND[kind] : eventMethod)(channel, arity);

const domains = Object.entries(surface.domains).map(([domain, methods]) => [
  domain,
  Object.fromEntries(Object.entries(methods).map(([name, spec]) => [name, bridgeMethod(spec)]))
]);

contextBridge.exposeInMainWorld(surface.name, {
  version: () => process.versions.electron,
  ...(surface.flat
    ? Object.assign({}, ...domains.map(([, methods]) => methods))
    : {
        /** @param {File} file */
        pathForFile: (file) => webUtils.getPathForFile(file),
        ...Object.fromEntries(domains)
      })
});
