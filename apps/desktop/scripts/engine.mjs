import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The engine checkout the desktop links (`.engine`, tooling/engine-source.mjs): the pinned
 * commit in the machine's cache, or your own ../engine after `just engine local`. */
export function engineRoot(desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "../../.engine"));
}

export function enginePackage(name, desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "node_modules", "@arden-hq", name));
}

/** True for your own ../engine checkout, which a build here must build first; false for the
 * pinned commit, which `just engine sync` built when it checked it out (it leaves `<folder>.built`). */
export function isLocalEngine(desktop = desktopRoot) {
  return !existsSync(`${engineRoot(desktop)}.built`);
}
