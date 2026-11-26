import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { CSS_SRC_FILE } from "./css-token-values.mjs";
import { LAYER_ORDER, isFeatureCssInDesign, layerOf } from "../apps/desktop/css-layers.mjs";

const SURFACES_LAYER = "surfaces"


const src = resolve(import.meta.dirname, "../apps/desktop/src");
const strict = process.argv.includes("--strict");

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
const css = walk(src).filter((path) => path.endsWith(".css")).map((path) => relative(src, path)).sort();

const findings = [];
const byLayer = new Map();
for (const file of css) {
  const layer = layerOf(file);
  if (layer === null) continue;
  byLayer.set(layer, [...(byLayer.get(layer) ?? []), file]);
  if (isFeatureCssInDesign(file)) findings.push(`${file}  feature CSS in design/: move it beside its feature.`);
  const text = readFileSync(join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of text.matchAll(/@layer\s+([\w-]+)\s*\{/g))
    if (!(file === CSS_SRC_FILE.app && match[1] === SURFACES_LAYER))
      findings.push(`${file}  a hand-written @layer ${match[1]} block: the wrapper owns layers.`);
}

const styles = readFileSync(join(src, "styles.css"), "utf8");
for (const match of styles.matchAll(/^@import\s+["']([^"']+)["'](?:\s+layer\(([\w-]+)\))?;/gm)) {
  if (!match[1].endsWith(".css")) continue;
  const file = relative(src, resolve(dirname(join(src, "styles.css")), match[1]));
  if (match[2] === undefined) findings.push(`styles.css  @import "${match[1]}" has no layer(...).`);
  else if (match[2] !== layerOf(file)) findings.push(`styles.css  @import "${match[1]}" is layer(${match[2]}); css-layers.mjs puts ${file} in ${layerOf(file)}.`);
}
const statements = [...styles.matchAll(/^@layer\s+[\w-]+(?:\s*,\s*[\w-]+)+\s*;/gm)];
if (statements.length !== 1) findings.push(`styles.css  expected one @layer order statement (${LAYER_ORDER.join(", ")}), found ${statements.length}.`);
else if (!styles.trimStart().startsWith(statements[0][0])) findings.push("styles.css  the @layer order statement must be the first line.");
else if (statements[0][0] !== `@layer ${LAYER_ORDER.join(", ")};`) findings.push(`styles.css  the @layer order is not the one in css-layers.mjs (${LAYER_ORDER.join(", ")}).`);

console.log("layer        files");
for (const layer of LAYER_ORDER) if (byLayer.has(layer)) console.log(`${layer.padEnd(12)} ${byLayer.get(layer).length}`);
console.log(`\n${findings.length} finding(s):`);
for (const finding of findings) console.log(`  ${finding}`);
if (strict && findings.length > 0) process.exitCode = 1;
