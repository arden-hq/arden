import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = new URL("..", import.meta.url).pathname;
const capture = join(here, ".capture");
const assets = join(here, "../apps/desktop/dist/renderer/assets");
const sprites = join(here, "../apps/desktop/src/components/ui/dot-loader");
const out = join(here, "public/demo");

const SCENES = ["space", "hand", "restart", "home", "refs", "thread", "auto", "agents"];

for (const need of [join(capture, "window.json"), assets, sprites])
  if (!existsSync(need)) throw new Error(`missing ${need}; see the steps at the top of this script`);

const invoice = readFileSync(join(out, "shots/invoice.png")).toString("base64");
const tidy = (html) => ["png", "jpeg"].reduce((text, type) => text.replaceAll(`data:image/${type};base64,${invoice}`, "/demo/shots/invoice.png"), html);
const tokens = (html) => html.split(/(?<=>)/);

function diff(a, b) {
  const trace = [];
  const v = new Map([[1, 0]]);
  const better = (d, k, at) => k === -d || (k !== d && (at.get(k - 1) ?? -1) < (at.get(k + 1) ?? -1));
  search: for (let d = 0; d <= a.length + b.length; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = better(d, k, v) ? v.get(k + 1) : v.get(k - 1) + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) (x++, y++);
      v.set(k, x);
      if (x >= a.length && y >= b.length) break search;
    }
  }
  const edits = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d > 0; d--) {
    const k = x - y;
    const from = better(d, k, trace[d]) ? k + 1 : k - 1;
    const px = trace[d].get(from);
    const py = px - from;
    while (x > px && y > py) (edits.push(["="]), x--, y--);
    edits.push(x === px ? ["+", b[y - 1]] : ["-"]);
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) (edits.push(["="]), x--, y--);
  return edits.reverse();
}

function patch(previous, html) {
  const ops = [];
  let copy = 0;
  let skip = 0;
  let insert = [];
  const flush = () => {
    if (skip || insert.length) ops.push([copy, skip, insert.join("")]), (copy = 0), (skip = 0), (insert = []);
  };
  for (const [op, token] of diff(previous, tokens(html))) {
    if (op === "=") flush(), copy++;
    else if (op === "-") skip++;
    else insert.push(token);
  }
  flush();
  return ops;
}
function apply(previous, ops) {
  const parts = [];
  let at = 0;
  for (const [copy, skip, insert] of ops) parts.push(...previous.slice(at, at + copy), insert), (at += copy + skip);
  return parts.concat(previous.slice(at)).join("");
}

const scenes = {};
for (const name of SCENES) {
  const { steps } = JSON.parse(readFileSync(join(capture, `${name}.json`), "utf8"));
  let previous;
  scenes[name] = steps.map((step) => {
    if (step.kind === "note") return step.html === null ? step : { ...step, html: tidy(step.html) };
    if (step.kind !== "frame") return step;
    const html = tidy(step.html);
    const { html: _html, ...rest } = step;
    if (previous === undefined) return (previous = tokens(html)), { ...rest, html };
    const ops = patch(previous, html);
    if (apply(previous, ops) !== html) throw new Error(`${name}: a frame does not rebuild from its patch`);
    previous = tokens(html);
    return { ...rest, patch: ops };
  });
}

const window = JSON.parse(readFileSync(join(capture, "window.json"), "utf8"));
const { "data-theme": _theme, ...captured } = window.attrs;
const attrs = { ...captured, "data-desktop": "true", style: (captured.style ?? "").replace(/--window-zoom:[^;]*;?/, "--window-zoom: 1;") };

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "frames.json"), JSON.stringify({ attrs, scenes }));

const app = join(out, "app");
rmSync(app, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
let css = readdirSync(assets)
  .filter((file) => file.endsWith(".css"))
  .sort()
  .map((file) => readFileSync(join(assets, file), "utf8"))
  .join("\n");
css = css.replace(/@font-face\{[^}]*font-family:KaTeX_[^}]*\}/g, "");
for (const [, file] of css.matchAll(/url\(\.\/([^)]+)\)/g)) if (existsSync(join(assets, file))) copyFileSync(join(assets, file), join(app, file));
writeFileSync(join(app, "app.css"), css);
writeFileSync(join(app, "motion-vars.css"), `:root{${Object.entries(window.motion).map(([k, v]) => `${k}:${v}`).join(";")}}`);

mkdirSync(join(out, "dot-loader"), { recursive: true });
for (const file of readdirSync(sprites).filter((f) => f.endsWith(".png"))) copyFileSync(join(sprites, file), join(out, "dot-loader", file));

const size = (file) => `${(readFileSync(file).length / 1024).toFixed(0)} KB`;
console.log(`frames.json ${size(join(out, "frames.json"))}, app.css ${size(join(app, "app.css"))}`);
console.log(Object.fromEntries(SCENES.map((name) => [name, scenes[name].filter((step) => step.kind === "frame").length])));
