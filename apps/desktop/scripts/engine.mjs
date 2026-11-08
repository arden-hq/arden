import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function enginePackage(name, desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "node_modules", "@arden-hq", name));
}

export function isSourceCheckout(packageRoot) {
  return existsSync(path.join(packageRoot, "src"));
}

export function engineRoot(desktop = desktopRoot) {
  return path.resolve(enginePackage("server", desktop), "../..");
}
