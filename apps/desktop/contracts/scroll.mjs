import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { PUNCTUATION } from "../../../tooling/node-values.mjs";

const src = resolve(import.meta.dirname, "../src");

const IGNORES = new Map();

const FOREIGN = new Set(["features/chat/lib/visualization.css"]);

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });

function* rules(text) {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, " ");
  const stack = [];
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === PUNCTUATION.openBrace) {
      stack.push({ head: body.slice(start, index).trim(), at: index });
      start = index + 1;
    } else if (char === PUNCTUATION.closeBrace) {
      const open = stack.pop();
      if (open && !open.head.startsWith("@")) {
        const inner = body.slice(open.at + 1, index);
        if (!inner.includes("{")) yield { selector: open.head, declarations: inner };
      }
      start = index + 1;
    } else if (char === PUNCTUATION.semicolon) start = index + 1;
  }
}

const SCROLLS_Y =
  /(?:^|[;\s])(?:overflow-y\s*:\s*(?:auto|scroll)|overflow\s*:\s*(?:(?:auto|scroll)(?:\s*;|\s*$|\s*!)|\S+\s+(?:auto|scroll)))/;

const subjectClass = (selector) => {
  const compound = selector
    .trim()
    .split(/\s*[>+~]\s*|\s+/)
    .at(-1);
  return compound
    ?.match(/\.([\w-]+)(?![\w-])/g)
    ?.at(-1)
    ?.slice(1);
};

const PAINTS =
  /(?:^|[;\s])(?:background(?:-color)?\s*:\s*(?!\s*(?:none|transparent)\s*(?:;|$))[^;]+|box-shadow\s*:\s*(?!\s*none\s*(?:;|$))[^;]+|border(?:-(?:top|bottom|left|right|block|inline)(?:-(?:start|end))?)?\s*:\s*(?![^;]*\btransparent\b)(?!\s*(?:0|none)\s*(?:;|$))[^;]+)/;

const scrollers = new Set();
const painters = new Set();
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  if (FOREIGN.has(relative(src, path))) continue;
  for (const rule of rules(readFileSync(path, "utf8"))) {
    const scrolls = SCROLLS_Y.test(rule.declarations);
    const paints = PAINTS.test(rule.declarations);
    if (!scrolls && !paints) continue;
    for (const selector of rule.selector.split(",")) {
      const name = subjectClass(selector);
      if (name === undefined) continue;
      if (scrolls) scrollers.add(name);
      if (paints) painters.add(name);
    }
  }
}
for (const name of IGNORES.keys()) {
  if (!scrollers.has(name))
    throw new Error(
      `contracts/scroll.mjs: "${name}" is in IGNORES but no stylesheet makes it scroll; remove it`
    );
  scrollers.delete(name);
}

const tokens = [
  "overflow-(?:y-)?(?:auto|scroll)",
  ...[...scrollers].sort().map((name) => name.replace(/[-]/g, "\\-"))
].join("|");
const SCROLLER = `/(^|[\\s:!])(${tokens})(?=\\s|$)/`;
const inClassName = `JSXAttribute[name.name='className'] :matches(Literal[value=${SCROLLER}], TemplateElement[value.raw=${SCROLLER}])`;
const OWN_EDGE = "/^(EdgeScroll|CodeWell|AnchoredPopover|RichTextField|PlainTextField)$/";
const FILE_EDGE =
  ":matches(JSXIdentifier[name='EdgeScroll'], CallExpression[callee.name=/^(useScrollFade|fadeEdges)$/])";
const MESSAGE =
  "A box that scrolls wears the house edge (AGENTS.md, Desktop scrolling): EdgeScroll as the scroller (useScrollFade where it must be another element). A box that keeps none says why in an oxlint-disable line.";

const scrollTokens = tokens;
const paintTokens = [
  "surface-[\\w-]+",
  "bg-(?!transparent(?=\\s|$)|none(?=\\s|$))\\S+",
  "border(?!-0(?=\\s|$)|-none(?=\\s|$)|-transparent(?=\\s|$))(?:-\\S+)?",
  "shadow(?!-none(?=\\s|$))(?:-\\S+)?",
  "ring(?!-0(?=\\s|$))(?:-\\S+)?",
  ...[...painters].sort().map((name) => name.replace(/[-]/g, "\\-"))
].join("|");
const PAINTED = `/(^|[\\s:!])(${paintTokens})(?=\\s|$)/`;
const SCROLLS_AND_PAINTS = `/^(?=.*(^|[\\s:!])(${scrollTokens})(?=\\s|$))(?=.*(^|[\\s:!])(${paintTokens})(?=\\s|$))/`;
const classMatches = (regex) =>
  `JSXAttribute[name.name='className'] :matches(Literal[value=${regex}], TemplateElement[value.raw=${regex}])`;
const ON_CONTENT =
  "The scroll edge goes on content, never on a box that paints (design/scroll.css, .scroll-frame): its mask dissolves the box's own fill, border, shadow and corners. Paint and cap on a .scroll-frame, scroll in its .scroll-frame__body with the edge on that.";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/dev/**"],
    forbid: [
      `JSXOpeningElement:not([name.name=${OWN_EDGE}]):not(:has(JSXAttribute[name.name='ref'])) > ${inClassName}`,
      `Program:not(:has(${FILE_EDGE})) JSXOpeningElement:not([name.name=${OWN_EDGE}]):has(JSXAttribute[name.name='ref']) > ${inClassName}`,
      `Program:not(:has(${FILE_EDGE})) Property[key.name=/^overflow(Y)?$/][value.value=/^(auto|scroll)$/]`
    ].join(", "),
    message: MESSAGE
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/dev/**"],
    forbid: [
      `JSXOpeningElement[name.name='EdgeScroll'] > ${classMatches(PAINTED)}`,
      `Program:has(${FILE_EDGE}) JSXOpeningElement:not([name.name=${OWN_EDGE}]):has(JSXAttribute[name.name='ref']) > ${classMatches(SCROLLS_AND_PAINTS)}`
    ].join(", "),
    message: ON_CONTENT
  },
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/dev/**", "src/components/ui/scrollFadeRuntime.ts"],
    forbid: [
      "Identifier[name='ScrollEdges'], JSXIdentifier[name='ScrollEdges']",
      ":matches(Literal[value=/(^|\\s)scroll-fade(\\s|$)/], TemplateElement[value.raw=/(^|\\s)scroll-fade(\\s|$)/])"
    ].join(", "),
    message:
      "The scroll edge has one recipe: EdgeScroll as the scroller, or useScrollFade / fadeEdges on another element (AGENTS.md, Desktop scrolling). ScrollEdges is retired, and the scroll-fade class is added only by EdgeScroll and fadeEdges, never written by hand."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/dev/**"],
    forbid: `JSXOpeningElement[name.name='AnchoredPopover'] > ${classMatches(`/(^|[\\s:!])(${scrollTokens}|max-h-\\S+)(?=\\s|$)/`)}`,
    message:
      "An anchored panel is capped by AnchoredPopover's `cap`, never by its class: a capped panel's body scrolls and wears the edge, so the panel's fill, border, shadow and corners stay whole."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/dev/**"],
    forbid: [
      `JSXOpeningElement[name.name='AnchoredPopover'] > ${classMatches("/(^|\\s)row-list(\\S*)(?=\\s|$)/")}`,
      "JSXOpeningElement[name.name='AnchoredPopover'] > JSXAttribute[name.name='className'] Identifier[name=/^ROW_LIST/]"
    ].join(", "),
    message:
      "An anchored panel's one child is its scroll body (design/scroll.css, .scroll-frame__body), so a row list's child selectors never reach rows written in the panel: put ROW_LIST / ROW_LIST_HAIRLINES on a box inside it."
  },
  {
    files: [
      "src/features/chat/**",
      "src/hooks/**",
      "src/lib/dom/**",
      "src/lib/navigation/**",
      "src/actions/**",
      "src/features/service-status/**",
      "src/app/**"
    ],
    ignores: ["src/lib/dom/scrollEngine.ts"],
    forbid: [
      "AssignmentExpression[left.property.name='scrollTop']",
      "CallExpression[callee.property.name=/^(scroll|scrollTo|scrollBy)$/]",
      "CallExpression[callee.name='traceChatScrollWrite']"
    ].join(", "),
    message:
      "Only the scroll engine (lib/dom/scrollEngine.ts) writes a chat scroller's position. Ask it: engine.follow, engine.land, or landOnChat* / jumpToLatest from outside the transcript."
  },
  {
    files: ["src/features/chat/components/**", "src/components/ui/HeightGlide.tsx"],
    ignores: ["src/features/chat/components/QuestionDock.tsx"],
    forbid: [
      ":matches(NewExpression[callee.name='ResizeObserver'], CallExpression[callee.name='useResizeObserver']) AssignmentExpression[left.object.property.name='style'][left.property.name=/^(height|minHeight|maxHeight|blockSize|width)$/]",
      ":matches(NewExpression[callee.name='ResizeObserver'], CallExpression[callee.name='useResizeObserver']) CallExpression[callee.object.property.name='style'][callee.property.name='setProperty']"
    ].join(", "),
    message:
      "No ResizeObserver callback in a transcript row or the bottom stack writes a size: the scroll engine's observer corrects the position once per resize, and a size written after it moves the lane again. Use a CSS transition."
  }
];
