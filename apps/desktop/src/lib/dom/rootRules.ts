import reducedMotionCss from "@/design/reduced-motion.css?raw";
import transitionsHeldCss from "@/design/transitions-held.css?raw";
import { layerOf } from "../../../css-layers.mjs";

type RootSwitch = "reduceMotion" | "themeSwitching" | "paneResizing" | "corners";

interface RootRuleSheet {
  readonly file: string;
  readonly css: string;
  readonly on: (root: DOMStringMap) => boolean;
}

const SHEETS: readonly RootRuleSheet[] = [
  {
    file: "design/reduced-motion.css",
    css: reducedMotionCss,
    on: (root) => root.reduceMotion === String(true)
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
