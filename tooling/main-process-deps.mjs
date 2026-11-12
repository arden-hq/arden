// The packaged app ships only `dependencies` of apps/desktop (electron-builder
// leaves devDependencies out). The main process (apps/desktop/electron) runs
// from that archive, so every package it loads must be listed there. 2.0.5
// failed its update smoke test because a package loaded with `await import()`
// had been moved to devDependencies.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const desktop = path.resolve(import.meta.dirname, "../apps/desktop");
const shipped = new Set(
  Object.keys(JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8")).dependencies)
);
// Provided by the Electron runtime itself.
const BUILT_IN = new Set(["electron"]);

const peersOf = (name) => {
  const file = path.join(desktop, "node_modules", name, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  return Object.keys(pkg.peerDependencies ?? {}).filter(
    (peer) => pkg.peerDependenciesMeta?.[peer]?.optional !== true
  );
};

const sources = readdirSync(path.join(desktop, "electron"), { recursive: true })
  .map(String)
  .filter((file) => /\.(cjs|mjs|js)$/.test(file))
  .filter((file) => !/(\.test\.|\.node-check\.|node_modules)/.test(file));

const missing = [];
for (const file of sources) {
  // Comments hold type-only `import("…")` references; they load nothing.
  const code = readFileSync(path.join(desktop, "electron", file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  for (const match of code.matchAll(/(?:require|import)\(\s*["']([^"']+)["']\s*\)|from\s+["']([^"']+)["']/g)) {
    const specifier = match[1] ?? match[2];
    if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
    const name = specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : specifier.split("/")[0];
    if (BUILT_IN.has(name)) continue;
    if (!shipped.has(name)) missing.push(`${file}: ${name}`);
    // The packager does not add a package's peers by itself.
    for (const peer of peersOf(name))
      if (!shipped.has(peer)) missing.push(`${file}: ${peer} (peer of ${name})`);
  }
}

if (missing.length > 0) {
  console.error(
    `The main process loads packages that are not in apps/desktop "dependencies", so the packaged app would not have them:\n  ${[...new Set(missing)].join("\n  ")}`
  );
  process.exit(1);
}
console.log(`Main process packages are all shipped (${sources.length} files checked).`);
