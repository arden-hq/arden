import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { familyOfProperty, utilityFamilies } from "./tailwind-families.mjs";

const ATTRIBUTE_PREFIX = Object.freeze({ data: "data", aria: "aria" });

const BUTTON_TAG = "Button";
const JSX_ATTRIBUTE = Object.freeze({
  iconOnly: "iconOnly",
  className: "className"
})

const root = resolve(import.meta.dirname, "..");
const src = join(root, "apps/desktop/src");
const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const strict = args.includes("--strict");
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined;

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
const files = walk(src);

const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""));

function* rules(text) {
  const stack = [];
  let current = "";
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") line++;
    if (ch === "{") {
      stack.push(current.trim());
      current = "";
    } else if (ch === "}") {
      const selector = stack.pop() ?? "";
      if (!selector.startsWith("@") && selector !== "") yield { selector, body: current, line, at: stack.filter((s) => s.startsWith("@")).join(" ") };
      current = "";
    } else current += ch;
  }
}

const cssIndex = new Map();
const cssFiles = files.filter((f) => f.endsWith(".css") && !f.endsWith("visualization.css") && !f.endsWith("utility-overrides.css"));
for (const path of cssFiles) {
  const rel = relative(src, path);
  for (const rule of rules(strip(readFileSync(path, "utf8")))) {
    const properties = [...rule.body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((m) => m[1]).filter((p) => !p.startsWith("--"));
    if (properties.length === 0) continue;
    if (/@layer surfaces/.test(rule.at)) continue;
    for (const selector of rule.selector.split(/,(?![^(]*\))/)) {
      const compound = selector.trim().split(/\s*[>+~]\s*|\s+(?![^(]*\))/).pop() ?? "";
      if (/::/.test(compound)) continue;
      const states = [
        ...[...compound.matchAll(/:(hover|focus-visible|focus-within|focus|active|disabled|checked|first-child|last-child)\b/g)].map((m) => m[1]),
        ...[...compound.matchAll(/\[(data|aria)-([\w-]+)/g)].map((m) => (m[1] === ATTRIBUTE_PREFIX.data ? `data-[${m[2]}]` : `aria-${m[2]}`))
      ];
      const conditional = /[:[]/.test(compound.replace(/:(?:where|is)\(([^)]*)\)/g, (all, inner) => (/[:[]/.test(inner) ? all : "")));
      const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
      for (const cls of classes) {
        const byFamily = cssIndex.get(cls) ?? new Map();
        for (const property of properties)
          for (const family of familyOfProperty(property))
            if (!byFamily.has(conditional ? `${family}?` : family) || (byFamily.get(conditional ? `${family}?` : family).contextual && compound === selector.trim()))
              byFamily.set(conditional ? `${family}?` : family, { file: rel, line: rule.line, selector: selector.trim(), at: rule.at, requires: classes, conditional, states, contextual: compound !== selector.trim() });
        cssIndex.set(cls, byFamily);
      }
    }
  }
}

const IMPLIED = { Input: ["arden-field"], Textarea: ["arden-field"], SwitchControl: ["switch-control"] };
function* classNames(code) {
  const implied = new Map();
  const source = ts.createSourceFile("element.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      let classes = IMPLIED[tag] ?? [];
      if (tag === BUTTON_TAG) {
        classes = ["arden-button"];
        for (const attribute of node.attributes.properties) {
          if (ts.isJsxSpreadAttribute(attribute)) classes = [];
          else if (attribute.name.getText(source) === JSX_ATTRIBUTE.iconOnly) {
            const value = attribute.initializer;
            if (value === undefined || (ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.TrueKeyword)) classes = ["arden-icon-button"];
            else if (ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.FalseKeyword) classes = ["arden-button"];
            else classes = [];
          }
        }
      }
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxAttribute(attribute) && attribute.name.getText(source) === JSX_ATTRIBUTE.className) implied.set(attribute.getStart(source), classes);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const match of code.matchAll(/\b(?:className|skin|\w*Class)\s*[=:]\s*/g)) {
    let i = match.index + match[0].length;
    let expression = "";
    if (code[i] === "\"" || code[i] === "'") {
      const end = code.indexOf(code[i], i + 1);
      expression = code.slice(i, end + 1);
    } else if (code[i] === "{") {
      let depth = 0;
      let j = i;
      for (; j < code.length && j - i < 4000; j++) {
        if (code[j] === "{") depth++;
        else if (code[j] === "}" && --depth === 0) break;
      }
      expression = code.slice(i + 1, j);
    } else if (/^(?:clsx|cn)\(/.test(code.slice(i, i + 5))) {
      let depth = 0;
      let j = code.indexOf("(", i);
      const start = j;
      for (; j < code.length && j - i < 4000; j++) {
        if (code[j] === "(") depth++;
        else if (code[j] === ")" && --depth === 0) break;
      }
      expression = code.slice(start, j + 1);
    }
    const tokens = [];
    const stack = [];
    let ternaries = 0;
    const scan = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(["'`])((?:(?!\1)[^\\]|\\.)*?)\1|(\?\?|\?\.)|(\?)|(:)|([,()])|(&&|\|\|)/g;
    let depth = 0;
    let previous = "";
    const scopes = [{ conditional: false, group: undefined }];
    for (const m of expression.matchAll(scan)) {
      if (m[0].startsWith("//") || m[0].startsWith("/*")) continue;
      if (m[1]) {
        const before = expression.slice(Math.max(0, m.index - 4), m.index).trimEnd();
        const after = expression.slice(m.index + m[0].length, m.index + m[0].length + 4).trimStart();
        if (/[!=]==?$/.test(before) || /^[!=]==?/.test(after)) {
          previous = "lit";
          continue;
        }
        const branch = previous === "?" || previous === ":" ? stack.at(-1) : undefined;
        const scope = scopes.at(-1);
        const group = branch ? `${branch.id}:${branch.side}` : scope.group;
        const conditional = branch !== undefined || previous === "&&" || scope.conditional;
        for (const token of m[2].replace(/\$\{[^}]*\}/g, " ").split(/\s+/).filter(Boolean)) tokens.push({ token, group, conditional });
        previous = "lit";
      } else if (m[4]) {
        stack.push({ id: ++ternaries, side: 0, depth });
        previous = "?";
      } else if (m[5]) {
        const top = stack.at(-1);
        if (top && top.depth === depth && top.side === 0) {
          top.side = 1;
          previous = ":";
        } else previous = "";
      } else if (m[7]) {
        previous = "&&";
      } else if (m[6]) {
        if (m[6] === "(") {
          const branch = previous === "?" || previous === ":" ? stack.at(-1) : undefined;
          const scope = scopes.at(-1);
          scopes.push({ conditional: scope.conditional || branch !== undefined || previous === "&&", group: branch ? `${branch.id}:${branch.side}` : scope.group });
          depth++;
        } else if (m[6] === ")") {
          if (scopes.length > 1) scopes.pop();
          depth--;
        }
        while (stack.length > 0 && (stack.at(-1).depth > depth || (m[6] === "," && stack.at(-1).depth === depth && stack.at(-1).side === 1))) stack.pop();
        previous = "";
      } else previous = "";
    }
    for (const cls of implied.get(match.index) ?? []) tokens.push({ token: cls, group: undefined, implied: true });
    if (tokens.length > 0) yield { tokens, line: code.slice(0, match.index).split("\n").length };
  }
}

const utilityFacet = (bare) => {
  if (/^(?:transition|duration|ease|delay)(?:-|$)/.test(bare)) return bare.split("-")[0];
  if (/^-?translate-[xyz]-/.test(bare)) return bare.replace(/^-/, "").slice(0, 11);
  if (/^rounded-[trblse]{1,2}-/.test(bare)) return bare.split("-")[1];
  if (/^outline-offset-/.test(bare)) return "offset";
  if (/^\[border-(?:start|end)-(?:start|end)-radius:/.test(bare)) return bare.slice(1, bare.indexOf(":"));
  if (/^\[--[\w-]+:/.test(bare)) return bare.slice(1, bare.indexOf(":"));
  if (/^gap-[xy]-/.test(bare)) return bare.slice(0, 5);
  if (/^(?:border|outline)(?:-[xytrblse])?(?:-(?:\d+|\[length:[^\]]*\]|\[[\d.]+px\]))?$/.test(bare)) return "width";
  if (/^(?:border|outline)(?:-[xytrblse])?-(?:solid|dashed|dotted|double|none|hidden)$/.test(bare)) return "style";
  if (/^(?:border|outline)-/.test(bare)) return "colour";
  return "";
};
const overlaps = (a, b) => {
  const [familiesA, facetA] = a.split("|");
  const [familiesB, facetB] = b.split("|");
  return facetA === facetB && familiesA.split(",").some((family) => familiesB.split(",").includes(family));
};
const clashes = (a, b) => {
  if (a.family === b.family) return true;
  if (!overlaps(a.family, b.family) || a.conditional === b.conditional) return false;
  const [base, override] = a.conditional ? [b, a] : [a, b];
  const wide = (entry) => entry.family.split("|")[0].split(",").length;
  return wide(override) > wide(base);
};
const conflicts = [];
const collisions = [];
for (const path of files.filter((f) => /\.tsx$/.test(f))) {
  const rel = relative(src, path);
  for (const { tokens, line } of classNames(readFileSync(path, "utf8"))) {
    const exclusive = (a, b) => {
      if (!a.group || !b.group) return false;
      const [ia, sa] = a.group.split(":");
      const [ib, sb] = b.group.split(":");
      return ia === ib && sa !== sb;
    };
    const utilities = [];
    for (const entry of tokens) {
      const bare = entry.token.replace(/^(?:(?:[a-z0-9-]+|\[[^\]]*\]|[a-z-]+-\[[^\]]*\](?:\/[\w-]+)?):)+/, "");
      const families = utilityFamilies(bare);
      const elsewhere = /\[[^\]]*&[^\]]*\]:/.test(entry.token.slice(0, entry.token.length - bare.length)) && /\[[^\]]*(&[_>+~]|[_>+~]&)[^\]]*\]:/.test(entry.token);
      if (families && !elsewhere) for (const family of families) utilities.push({ ...entry, family, plain: bare === entry.token, variants: entry.token.slice(0, entry.token.length - bare.length).split(":").filter(Boolean) });
    }
    const chained = [];
    for (const entry of tokens) {
      const bare = entry.token.replace(/^(?:(?:[a-z0-9-]+|\[[^\]]*\]|[a-z-]+-\[[^\]]*\](?:\/[\w-]+)?):)+/, "");
      const families = utilityFamilies(bare);
      if (families) chained.push({ ...entry, family: `${families.join(",")}|${utilityFacet(bare)}`, prefix: entry.token.slice(0, entry.token.length - bare.length) });
    }
    for (const [index, a] of chained.entries())
      for (const b of chained.slice(index + 1))
        if (clashes(a, b) && a.prefix === b.prefix && a.token !== b.token && !exclusive(a, b) && !(a.conditional && b.conditional) && !collisions.some((c) => c.tsx === rel && c.line === line && c.family === a.family && c.prefix === a.prefix))
          collisions.push({ tsx: rel, line, family: a.family, prefix: a.prefix, first: a.token, second: b.token });
    if (utilities.length === 0) continue;
    for (const entry of tokens) {
      if (utilityFamilies(entry.token) !== null) continue;
      const byFamily = cssIndex.get(entry.token);
      if (!byFamily) continue;
      for (const [key, where] of byFamily) {
        const family = key.replace(/\?$/, "");
        if (entry.implied && where.contextual) continue;
        const utility = utilities.find(
          (u) =>
            u.family === family &&
            (!where.conditional || u.plain || u.variants.some((v) => where.states.includes(v))) &&
            u.token !== entry.token &&
            !exclusive(u, entry) &&
            where.requires.every((cls) => tokens.some((t) => t.token === cls && !exclusive(u, t)))
        );
        if (utility !== undefined)
          conflicts.push({ tsx: rel, line, class: entry.token, utility: utility.token, family, css: `${where.file}:${where.line}`, selector: where.selector, media: where.at });
      }
    }
  }
}

const utilityTargets = [...cssIndex]
  .filter(([cls]) => utilityFamilies(cls) !== null && /^(?:[a-z0-9]+)(?:-[a-z0-9[\]().,/%]+)*$/.test(cls))
  .map(([cls, byFamily]) => ({ cls, where: [...new Set([...byFamily.values()].map((w) => `${w.file}:${w.line}`))] }));

const count = (key) => {
  const map = new Map();
  for (const conflict of conflicts) map.set(conflict[key], (map.get(conflict[key]) ?? 0) + 1);
  return [...map].sort((a, b) => b[1] - a[1]);
};
console.log(`${conflicts.length} element conflicts (a utility and a class rule write the same property)`);
console.log("\nby TSX file:");
for (const [file, n] of count("tsx")) console.log(`  ${String(n).padStart(3)}  ${file}`);
console.log("\nby CSS file:");
for (const [file, n] of count("css").reduce((acc, [loc, n]) => {
  const file = loc.replace(/:\d+$/, "");
  const found = acc.find((e) => e[0] === file);
  if (found) found[1] += n;
  else acc.push([file, n]);
  return acc;
}, []).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${file}`);
console.log("\nby property family:");
for (const [family, n] of count("family")) console.log(`  ${String(n).padStart(3)}  ${family}`);
console.log(`\nCSS rules that target a Tailwind utility class name (${utilityTargets.length} classes):`);
for (const t of utilityTargets) console.log(`  .${t.cls}  ${t.where.slice(0, 3).join("  ")}${t.where.length > 3 ? " ..." : ""}`);
if (verbose) for (const c of conflicts) console.log(`${c.tsx}:${c.line}  .${c.class} (${c.family}) vs ${c.utility}   [${c.css}${c.media ? ` ${c.media}` : ""}]`);
if (jsonOut) (await import("node:fs")).writeFileSync(jsonOut, JSON.stringify(conflicts, null, 1));
if (strict && conflicts.length > 0) process.exitCode = 1;
if (collisions.length > 0) {
  console.log(`\n${collisions.length} utility collisions (two classes on one element write the same property; Tailwind's sort order, not the source order, picks the winner):`);
  for (const c of collisions) console.log(`${c.tsx}:${c.line}  ${c.first} vs ${c.second}`);
}
if (strict && collisions.length > 0) process.exitCode = 1;
