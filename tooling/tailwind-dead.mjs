import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const desktop = join(root, "apps/desktop");
const src = join(desktop, "src");
const require = createRequire(import.meta.url);
const { compile } = require("tailwindcss");

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
const files = walk(src);

const TAILWIND_PACKAGE = "tailwindcss";
const PACKAGE_SHEETS = new Map([[TAILWIND_PACKAGE, "tailwindcss/index.css"], ["tailwindcss/theme.css", "tailwindcss/theme.css"], ["tailwindcss/preflight.css", "tailwindcss/preflight.css"], ["tailwindcss/utilities.css", "tailwindcss/utilities.css"]]);
const loadStylesheet = async (id, base) => {
  const path = PACKAGE_SHEETS.has(id) ? require.resolve(PACKAGE_SHEETS.get(id)) : resolve(base, id);
  return { path, base: dirname(path), content: readFileSync(path, "utf8") };
};
const compiler = await compile(readFileSync(join(src, "styles.css"), "utf8"), {
  base: src,
  loadStylesheet,
  loadModule: async () => ({ module: {}, base: src })
});

const MODEL_MARKUP_SHEET = "features/chat/lib/visualization.css";
const stylesheetClasses = new Set();
for (const path of files.filter((file) => file.endsWith(".css") && !file.endsWith(MODEL_MARKUP_SHEET))) {
  const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) stylesheetClasses.add(match[1]);
}

const CLASS_HOLDER = /class/i;
const CLASS_CALLS = new Set(["clsx", "cn", "cx"]);
const holdsClasses = (node) => {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (ts.isJsxAttribute(at)) return CLASS_HOLDER.test(at.name.getText());
    if (ts.isCallExpression(at) && CLASS_CALLS.has(at.expression.getText())) return true;
    if (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at) || ts.isPropertyDeclaration(at)) return CLASS_HOLDER.test(at.name.getText());
    if (ts.isFunctionLike(at) || ts.isSourceFile(at)) return false;
  }
  return false;
};

const outsideBrackets = (token) => token.replace(/\[[^\]]*\]/g, (inner) => "_".repeat(inner.length));
const VARIANT = /^(?:@?[a-z][\w-]*(?:-\[[^\]]*\])?(?:\/[\w-]+)?|\[[^\]]*\])$/;
const parts = (token) => {
  const mask = outsideBrackets(token);
  const cuts = [...mask.matchAll(/:/g)].map((match) => match.index);
  const pieces = [];
  let start = 0;
  for (const cut of cuts) {
    pieces.push(token.slice(start, cut));
    start = cut + 1;
  }
  pieces.push(token.slice(start));
  return { variants: pieces.slice(0, -1), utility: pieces.at(-1) };
};
const VALUE_ROOT =
  /^-?(?:text|bg|border(?:-[xytrblse])?|rounded(?:-[a-z]+)?|font|leading|tracking|shadow|ring|outline|duration|ease|delay|p[xytrblse]?|m[xytrblse]?|w|h|size|min-[wh]|max-[wh]|gap(?:-[xy])?|inset(?:-[xy])?|top|right|bottom|left|z|opacity|whitespace|decoration|fill|stroke|grid-cols|grid-rows|col-span|row-span|items|justify|self|place-[a-z]+|basis|order|overflow(?:-[xy])?|cursor|translate-[xy]|scale|rotate|aspect|object|line-clamp|animate|accent|caret|origin)-[\w.\/-]+$/;
const isUtilityShaped = (token) => {
  if (!/^[!@\[a-z-]/.test(token) || /["'{};]|:\/\/|__/.test(token) || token.endsWith(":")) return false;
  const { variants, utility } = parts(token.replace(/^!|!$/g, ""));
  if (utility === "" || !variants.every((variant) => VARIANT.test(variant))) return false;
  if (variants.length === 0 && stylesheetClasses.has(utility)) return false;
  return variants.length > 0 || /^-?[a-z][\w-]*-(?:\[|\()|^\[[\w-]+:/.test(utility) || VALUE_ROOT.test(utility);
};

const pseudoPainters = new Set();
for (const path of files.filter((file) => file.endsWith(".css"))) {
  const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const rule of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\bcontent\s*:/.test(rule[2])) continue;
    if (/::(?:before|after)\s*$/.test(rule[1].trim()))
      for (const match of rule[1].matchAll(/\.(-?[A-Za-z][\w-]*)/g)) pseudoPainters.add(match[1]);
  }
}
const hairlineOwners = new Set(
  [...readFileSync(join(src, "components/layout/row-hairlines.css"), "utf8").matchAll(/\.(-?[A-Za-z][\w-]*)/g)].map((match) => match[1])
);
const PSEUDO_GEOMETRY = /^(?:-?inset(?:-[xy])?|-?(?:top|right|bottom|left)|w|h|size)-/;
const PSEUDO_PAINT = /^(?:content|bg|shadow|border|ring|outline|mask)(?:-|$|\[)/;
const geometryOnly = (text) => {
  const groups = new Map();
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const { variants, utility } = parts(token);
    const at = variants.findIndex((variant) => variant === "before" || variant === "after");
    if (at === -1) continue;
    const group = `${variants.slice(0, at + 1).join(":")}`;
    const entry = groups.get(group) ?? { geometry: false, paint: false };
    const bare = utility.replace(/^!/, "");
    if (PSEUDO_GEOMETRY.test(bare)) entry.geometry = true;
    if (PSEUDO_PAINT.test(bare) || /^\[(?:content|background|box-shadow|mask)/.test(bare)) entry.paint = true;
    groups.set(group, entry);
  }
  return [...groups.values()].some((entry) => entry.geometry && !entry.paint);
};
const orphanGeometry = [];

const uses = new Map();
const carried = new Set();
const carriedPrefixes = [];
const carriedSuffixes = [];
const variantClasses = new Map();
const noteVariantClasses = (token, where) => {
  for (const bracket of token.match(/\[[^\]]*\]/g) ?? [])
    for (const match of bracket.matchAll(/\.(-?[A-Za-z][\w\\-]*)/g)) {
      const name = match[1].split(/(?<!\\)_/)[0].replaceAll("\\_", "_");
      variantClasses.set(name, [...(variantClasses.get(name) ?? []), where]);
    }
};
for (const path of files.filter((file) => /\.tsx?$/.test(file))) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
    const text = literal ? (node.rawText ?? node.text) : undefined;
    if (text !== undefined) {
      if ((ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) && /[\w-]-$/.test(text)) carriedPrefixes.push(text.split(/\s+/).at(-1));
      if ((ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /^[\w-]/.test(text)) carriedSuffixes.push(text.split(/\s+/)[0]);
      for (const markup of text.matchAll(/class="([^"]*)"/g)) for (const name of markup[1].split(/\s+/)) carried.add(name);
      for (const token of text.split(/\s+/).filter(Boolean)) {
        carried.add(token);
        if (token.includes("[") && holdsClasses(node)) noteVariantClasses(token, `${relative(src, path)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    if (text !== undefined && holdsClasses(node) && geometryOnly(text)) {
      let owner = node;
      while (owner.parent !== undefined && !ts.isJsxAttribute(owner) && !(ts.isCallExpression(owner) && CLASS_CALLS.has(owner.expression.getText()))) owner = owner.parent;
      const names = owner.getText().split(/[\s"'`{}(),?:]+/);
      if (!names.some((name) => hairlineOwners.has(name) && pseudoPainters.has(name)))
        orphanGeometry.push(`${relative(src, path)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    }
    if (text !== undefined && holdsClasses(node))
      for (const token of text.split(/\s+/).filter(Boolean)) {
        if (!isUtilityShaped(token)) continue;
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        uses.set(token, [...(uses.get(token) ?? []), `${relative(src, path)}:${line}`]);
      }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const dead = [];
for (const [token, where] of uses) {
  const before = compiler.build([]).length;
  if (compiler.build([token]).length === before) dead.push({ token, where });
}

const overrides = readFileSync(join(src, "design/utility-overrides.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const usedTokens = new Set([...uses.keys()]);
for (const path of files.filter((file) => /\.tsx?$/.test(file))) for (const word of readFileSync(path, "utf8").split(/[\s"'`{}()]+/)) usedTokens.add(word);
const orphanOverrides = [...new Set([...overrides.matchAll(/\.(-?[a-z][\w-]*)/g)].map((match) => match[1]))].filter((name) => !usedTokens.has(name));
for (const name of orphanOverrides) dead.push({ token: `.${name} in design/utility-overrides.css`, where: ["no class name in the source uses it"] });

const RENDERED_BY_LIBRARIES = [/^hljs-/, /^xterm/, /^(?:class|function)_$/, /^(?:contains-task-list|task-list-item|footnotes)$/];
for (const path of files.filter((file) => file.endsWith(".css") && !file.endsWith(MODEL_MARKUP_SHEET))) {
  const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const selector of text.matchAll(/([^{}]+)\{/g)) {
    if (selector[1].trim().startsWith("@")) continue;
    for (const match of selector[1].matchAll(/\.(-?[A-Za-z][\w-]*)/g))
      if (!RENDERED_BY_LIBRARIES.some((pattern) => pattern.test(match[1]))) {
        const where = `${relative(src, path)}:${text.slice(0, selector.index).split("\n").length}`;
        variantClasses.set(match[1], [...(variantClasses.get(match[1]) ?? []), where]);
      }
  }
}
for (const [name, where] of variantClasses)
  if (!carried.has(name) && !carriedPrefixes.some((prefix) => name.startsWith(prefix)) && !carriedSuffixes.some((suffix) => suffix.length > 2 && name.endsWith(suffix)))
    dead.push({ token: `.${name} in a selector`, where: [...new Set(where)].concat("no element carries this class") });

for (const where of orphanGeometry)
  dead.push({ token: "before:/after: geometry with no paint and no hairline hook class", where: [where, "name a class listed in row-hairlines.css on the same element so the shared rule draws the line"] });

if (dead.length === 0) {
  console.log(`tailwind-dead: ${uses.size} utility classes, every one produces CSS`);
} else {
  for (const { token, where } of dead) console.error(`${token}  ${where.slice(0, 4).join(" ")}${where.length > 4 ? ` +${where.length - 4}` : ""}`);
  console.error(`\ntailwind-dead: ${dead.length} class names do nothing: a utility that compiles to no CSS needs a theme key, an arbitrary value or a stylesheet class; a selector naming a class that no element carries needs the class put back on its element or the rule deleted.`);
  process.exit(1);
}
