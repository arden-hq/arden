const { contextBridge, ipcRenderer, webUtils } = require("electron");

// A sandboxed preload cannot require ipc-contract.cjs, so main hands each
// window its surface of the contract as an argument (`surfaceArgument`):
// the global's name, and for each method its kind, channel and arity.
const SURFACE_ARGUMENT = "--arden-ipc-surface=";
const argument = process.argv.find((value) => value.startsWith(SURFACE_ARGUMENT));
if (argument === undefined) throw new Error("This window was opened without its IPC surface");
const surface = JSON.parse(argument.slice(SURFACE_ARGUMENT.length));

/** @param {[kind: string, channel: string, arity?: number]} spec */
const bridgeMethod = ([kind, channel, arity]) => {
  if (kind === "invoke")
    return (/** @type {unknown[]} */ ...args) =>
      ipcRenderer.invoke(channel, ...args.slice(0, arity));
  if (kind === "send")
    return (/** @type {unknown[]} */ ...args) => ipcRenderer.send(channel, ...args.slice(0, arity));
  /** @param {(...payload: unknown[]) => void} callback */
  return (callback) => {
    /** @param {unknown} _event @param {unknown[]} payload */
    const listener = (_event, ...payload) => callback(...payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.off(channel, listener);
  };
};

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
