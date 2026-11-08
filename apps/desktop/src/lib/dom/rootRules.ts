import reducedMotionCss from "@/design/reduced-motion.css?raw";
import transitionsHeldCss from "@/design/transitions-held.css?raw";
import { layerOf } from "../../../css-layers.mjs";

type RootSwitch = "reduceMotion" | "themeSwitching" | "paneResizing" | "corners";

interface RootRuleSheet {
  readonly file: string;
  readonly css: string;
  readonly on: (root: DOMStringMap) => boolean;
}

/**
 * Rules that reach every element and its ::before/::after while a switch on
 * `<html>` is on. In the page's own sheets such a rule is matched against
 * every element on every style pass even while its switch is off (Chromium
 * cannot reject it early: the gate is an ancestor attribute), which cost a
 * chat switch 6–9 ms of style. So each lives in its own sheet, attached only
 * while its switch is on, in the layer the cascade table gives it.
 */
const SHEETS: readonly RootRuleSheet[] = [
  {
    file: "design/reduced-motion.css",
    css: reducedMotionCss,
    on: (root) => root.reduceMotion === "true"
  },
  {
    file: "design/transitions-held.css",
    css: transitionsHeldCss,
    on: (root) => root.themeSwitching !== undefined || root.paneResizing !== undefined
  }
];

let attached:
  | readonly { readonly rule: RootRuleSheet; readonly sheet: CSSStyleSheet }[]
  | undefined;

function sheets(): typeof attached {
  if (attached !== undefined) return attached;
  if (typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) return undefined;
  attached = SHEETS.map((rule) => {
    const sheet = new CSSStyleSheet();
    const layer = layerOf(rule.file);
    sheet.replaceSync(layer === null ? rule.css : `@layer ${layer} {\n${rule.css}\n}`);
    sheet.disabled = true;
    return { rule, sheet };
  });
  document.adoptedStyleSheets = [
    ...document.adoptedStyleSheets,
    ...attached.map(({ sheet }) => sheet)
  ];
  return attached;
}

export function setRootSwitch(name: RootSwitch, value: string | undefined): void {
  const root = document.documentElement.dataset;
  if (value === undefined) delete root[name];
  else root[name] = value;
  for (const { rule, sheet } of sheets() ?? []) {
    const disabled = !rule.on(root);
    if (sheet.disabled !== disabled) sheet.disabled = disabled;
  }
}
