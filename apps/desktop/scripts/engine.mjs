import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonFileSync } from "../../../tooling/json-edge.mjs";

export const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function engineRoot(desktop = desktopRoot) {
  return path.resolve(desktop, "../..");
}

export function enginePackage(name, desktop = desktopRoot) {
  const root = engineRoot(desktop);
  if (name === "server") return path.join(root, "apps", "server");
  return path.join(root, "libs", name);
}

const RENDERER_ENGINE_PACKAGES = ["libs/answer-ui", "libs/protocol", "libs/std"];

export function sharedRendererDependencies(desktop = desktopRoot) {
  const root = engineRoot(desktop);
  const desktopManifest = readJsonFileSync(path.join(desktop, "package.json"));
  const desktopDeps = new Set(
    Object.keys({ ...desktopManifest.dependencies, ...desktopManifest.devDependencies })
  );
  const names = new Set(
    RENDERER_ENGINE_PACKAGES.flatMap((folder) => {
      const manifest = readJsonFileSync(path.join(root, folder, "package.json"));
      return Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    }).filter((name) => !name.startsWith("@arden-hq/") && desktopDeps.has(name))
  );
  return [...names].sort();
}
