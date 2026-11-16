import { existsSync, readFileSync, realpathSync } from "node:fs";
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

/** The engine packages the renderer imports. The server and its thread are bundled on their own. */
const RENDERER_ENGINE_PACKAGES = ["libs/answer-ui", "libs/protocol", "libs/std"];

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** The version of `name` that a module in `from` gets, or undefined when none is installed above it. */
function installedVersion(from, name) {
  for (let folder = from; ; folder = path.dirname(folder)) {
    const manifest = path.join(folder, "node_modules", name, "package.json");
    if (existsSync(manifest)) return readJson(manifest).version;
    if (folder === path.dirname(folder)) return undefined;
  }
}

/** Every third-party package that both the renderer's engine packages and the desktop install,
 * with the version on each side. The renderer must bundle one copy of each: two copies of `effect`
 * or `zod` do not recognise each other's values. */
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
