import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { readJsonFileSync } from "./json-edge.mjs"

const root = path.resolve(import.meta.dirname, "..");
const desktop = path.resolve(root, "apps/desktop");
const shipped = new Set(
  Object.keys(readJsonFileSync(path.join(desktop, "package.json")).dependencies)
);
const PROVIDED_BY_ELECTRON = new Set(["electron"]);

const requiredPeersOf = (name) => {
  const candidates = [
    path.join(desktop, "node_modules", name, "package.json"),
    path.join(root, "node_modules", name, "package.json")
  ];
  const file = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
  const pkg = readJsonFileSync(file);
  return Object.keys(pkg.peerDependencies ?? {}).filter(
    (peer) => pkg.peerDependenciesMeta?.[peer]?.optional !== true
  );
};

const sources = readdirSync(path.join(desktop, "electron"), { recursive: true })
  .map(String)
  .filter((file) => /\.(cjs|mjs|js|ts)$/.test(file))
  .filter((file) => !/(\.d\.c?ts$|\.test\.|\.node-check\.|node_modules)/.test(file));

const missing = [];
for (const file of sources) {
  const codeWithoutCommentImports = readFileSync(path.join(desktop, "electron", file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^\s*import\s+type\b[^;]*;?/gm, "");
  for (const match of codeWithoutCommentImports.matchAll(/(?:require|import)\(\s*["']([^"']+)["']\s*\)|from\s+["']([^"']+)["']/g)) {
    const specifier = match[1] ?? match[2];
    if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
    const name = specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : specifier.split("/")[0];
    if (PROVIDED_BY_ELECTRON.has(name)) continue;
    if (!shipped.has(name)) missing.push(`${file}: ${name}`);
    for (const peer of requiredPeersOf(name))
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
