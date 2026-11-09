import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function enginePackage(name, desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "node_modules", "@arden-hq", name));
}

/** True for a linked engine checkout (`just engine local`), which must be built
 * first; false for a package installed from npm, which ships its build. */
export function isSourceCheckout(packageRoot) {
  return (
    !packageRoot.split(path.sep).includes("node_modules") &&
    existsSync(path.join(packageRoot, "src"))
  );
}

/** The engine checkout root. Only a linked engine has one (the relay is not on npm). */
export function engineRoot(desktop = desktopRoot) {
  const server = enginePackage("server", desktop);
  if (!isSourceCheckout(server))
    throw new Error(
      "This needs your local engine: run `just link` in ../engine, then `just engine local`."
    );
  return path.resolve(server, "../..");
}
