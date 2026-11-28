import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const desktop = join(root, "apps/desktop");
const src = join(desktop, "src");
const require = createRequire(join(desktop, "package.json"));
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

const stylesheetClasses = new Set();
for (const path of files.filter((file) => file.endsWith(".css"))) {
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

const uses = new Map();
for (const path of files.filter((file) => /\.tsx?$/.test(file))) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
    const text = literal ? node.text : undefined;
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

if (dead.length === 0) {
  console.log(`tailwind-dead: ${uses.size} utility classes, every one produces CSS`);
} else {
  for (const { token, where } of dead) console.error(`${token}  ${where.slice(0, 4).join(" ")}${where.length > 4 ? ` +${where.length - 4}` : ""}`);
  console.error(`\ntailwind-dead: ${dead.length} class names look like Tailwind utilities but produce no CSS. Use a theme key that exists, an arbitrary value, or a stylesheet class.`);
  process.exit(1);
}
