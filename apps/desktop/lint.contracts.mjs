import { globSync, readdirSync, readFileSync } from "node:fs";
import { matchesGlob, relative, resolve } from "node:path";
import { readJsonFileSync } from "../../tooling/json-edge.mjs"
import { ENV_FLAG } from "../../tooling/node-values.mjs"

const desktopRoot = import.meta.dirname;

const moduleStems = new Map();
for (const path of globSync("src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", { cwd: desktopRoot }).sort()) {
  if (/\.d\.(?:ts|mts|cts)$/.test(path)) continue;
  const stem = path.replace(/\.[^.]+$/, "").toLowerCase();
  const previous = moduleStems.get(stem);
  if (previous !== undefined)
    throw new Error(`lint.contracts.mjs: ambiguous extensionless modules "${previous}" and "${path}"; rename one basename so their case-insensitive stems differ across source extensions.`);
  moduleStems.set(stem, path);
}

/** @typedef {{ files: readonly string[], ignores?: readonly string[], forbid?: string, require?: string, baseline?: string, message: string }} SourceContract */

/** @type {ReadonlyArray<SourceContract>} */
const sourceContracts = (
  await Promise.all(
    readdirSync(resolve(desktopRoot, "contracts"))
      .filter((name) => name.endsWith(".mjs"))
      .sort()
      .map(async (name) => (await import(`./contracts/${name}`)).default)
  )
).flat();

const globFiles = new Map();
const filesOf = (glob) => {
  let files = globFiles.get(glob);
  if (files === undefined) {
    files = new Set(globSync(glob, { cwd: desktopRoot }));
    globFiles.set(glob, files);
  }
  return files;
};
const knownFiles = new Set(moduleStems.values());

for (const row of sourceContracts) {
  for (const glob of row.files) {
    if (filesOf(glob).size === 0) {
      throw new Error(`lint.contracts.mjs: "${glob}" names no file; move its row with the file (${row.message})`);
    }
  }
}

export const contractBaselinePath = resolve(desktopRoot, "../../tooling/baselines/contracts.json");
const contractBaseline = readJsonFileSync(contractBaselinePath);
for (const row of sourceContracts) {
  if (row.baseline !== undefined && contractBaseline[row.baseline] === undefined) {
    throw new Error(`lint.contracts.mjs: baseline "${row.baseline}" is not in tooling/baselines/contracts.json`);
  }
}

export const baselinedContracts = sourceContracts
  .filter((row) => row.baseline !== undefined)
  .map((row) => ({ baseline: row.baseline, message: row.message }));

const countAll = process.env.ARDEN_CONTRACT_COUNT === ENV_FLAG.on;

export function contractsFor(filename) {
  const path = relative(desktopRoot, resolve(filename));
  const names = knownFiles.has(path) ? (glob) => filesOf(glob).has(path) : (glob) => matchesGlob(path, glob);
  return sourceContracts
    .filter((row) => row.files.some(names) && !(row.ignores ?? []).some(names))
    .map((row) => {
      const selector = row.require === undefined ? row.forbid : `Program:not(:has(${row.require}))`;
      const allowed =
        row.baseline === undefined || countAll ? undefined : ((contractBaseline[row.baseline] ?? {})[path] ?? 0);
      return [selector, row.message, undefined, allowed];
    });
}
