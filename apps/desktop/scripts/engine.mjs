import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonFileSync } from "../../../tooling/json-edge.mjs";

export const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function engineRoot(desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "../../.engine"));
}

export function enginePackage(name, desktop = desktopRoot) {
  return realpathSync(path.join(desktop, "node_modules", "@arden-hq", name));
}

export function isLocalEngine(desktop = desktopRoot) {
  return !existsSync(`${engineRoot(desktop)}.built`);
}

const RENDERER_ENGINE_PACKAGES = ["libs/answer-ui", "libs/protocol", "libs/std"];

const readJson = (file) => readJsonFileSync(file);

function installedVersion(from, name) {
  for (let folder = from; ; folder = path.dirname(folder)) {
    const manifest = path.join(folder, "node_modules", name, "package.json");
    if (existsSync(manifest)) return readJson(manifest).version;
    if (folder === path.dirname(folder)) return undefined;
  }
}

export function sharedRendererDependencies(desktop = desktopRoot) {
  const engine = engineRoot(desktop);
  const names = new Set(
    RENDERER_ENGINE_PACKAGES.flatMap((folder) => {
      const manifest = readJson(path.join(engine, folder, "package.json"));
      return Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    }).filter((name) => !name.startsWith("@arden-hq/"))
  );
  return [...names]
    .sort()
    .map((name) => ({
      name,
      engine: RENDERER_ENGINE_PACKAGES.map((folder) =>
        installedVersion(path.join(engine, folder), name)
      ).find((version) => version !== undefined),
      app: installedVersion(desktop, name)
    }))
    .filter(({ app }) => app !== undefined);
}
