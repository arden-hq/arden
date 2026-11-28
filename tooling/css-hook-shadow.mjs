import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "apps/desktop/src");
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
const files = walk(src);
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "");

function* rules(text) {
  const stack = [];
  let current = "";
  for (const ch of text) {
    if (ch === "{") {
      stack.push(current.trim());
      current = "";
    } else if (ch === "}") {
      const selector = stack.pop() ?? "";
      if (!selector.startsWith("@") && selector !== "") yield { selector, body: current };
      current = "";
    } else if (ch === ";" && stack.length > 0) current += ch;
    else current += ch;
  }
}

const setters = new Map();
const note = (name, where) => setters.set(name, [...(setters.get(name) ?? []), where]);
const parsed = [];
for (const path of files.filter((file) => file.endsWith(".css"))) {
  for (const rule of rules(strip(readFileSync(path, "utf8")))) {
    const own = [...rule.body.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:([^;]*)/g)].map((match) => ({ name: match[1], value: match[2].trim() }));
    for (const { name } of own) note(name, { file: relative(src, path), selector: rule.selector });
    parsed.push({ file: relative(src, path), ...rule, own });
  }
}
for (const path of files.filter((file) => /\.tsx?$/.test(file)))
  for (const match of readFileSync(path, "utf8").matchAll(/(?<=^|[\s"'`])(?:[a-z-]+(?:-\[[^\]&]*\])?(?:\/[\w-]+)?:)*\[(--[\w-]+):/g)) note(match[1], { file: relative(src, path), selector: "class" });

const found = [];
for (const rule of parsed)
  for (const { name, value } of rule.own) {
    if (/var\(/.test(value)) continue;
    if (!new RegExp(`var\\(${name}\\)`).test(rule.body)) continue;
    const elsewhere = (setters.get(name) ?? []).filter((where) => where.selector === "class");
    if (elsewhere.length > 0) found.push(`${rule.file}: ${rule.selector} sets ${name}: ${value} and reads it, so ${elsewhere.map((where) => `${where.file} ${where.selector}`).slice(0, 2).join("; ")} can never reach it. Read var(${name}, ${value}) instead.`);
  }

const withFallback = new Set();
for (const path of files.filter((file) => /\.(css|tsx?)$/.test(file)))
  for (const match of readFileSync(path, "utf8").matchAll(/var\((--[\w-]+),/g)) withFallback.add(match[1]);
for (const rule of parsed)
  if (/^(?::root|html)$/.test(rule.selector) && !rule.file.startsWith("design/"))
    for (const { name } of rule.own)
      if (withFallback.has(name)) found.push(`${rule.file}: :root sets ${name}, so every var(${name}, fallback) reads the root value instead of its fallback. Leave the default to the readers.`);

if (found.length > 0) {
  console.error(found.join("\n"));
  process.exit(1);
}
console.log("css-hook-shadow: no stylesheet rule shadows a custom property that a class name sets");
