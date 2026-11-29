const { MOTION_CSS_VARIABLES } = await import("../src/lib/motion/tokens.ts");

const escape = (name) => name.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const published = Object.keys(MOTION_CSS_VARIABLES).map(escape).join("|");
const declaresPublished = `/(^|[;{\\s])(${published})\\s*:/`;
const readsUnpublished = `/var\\(--motion-(?!(${Object.keys(MOTION_CSS_VARIABLES)
  .map((name) => escape(name.slice("--motion-".length)))
  .join("|")})[,)\\s])/`;

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/motion/**"],
    forbid: [
      `Property[key.value=/^(${published})$/]`,
      `Literal[value=${declaresPublished}]`,
      `TemplateElement[value.raw=${declaresPublished}]`
    ].join(", "),
    message:
      "Motion tokens are declared once, by the motion engine from lib/motion/tokens.ts; read them, never declare them."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid: [
      `Literal[value=${readsUnpublished}]`,
      `TemplateElement[value.raw=${readsUnpublished}]`
    ].join(", "),
    message:
      "This var(--motion-*) is not a published motion token (MOTION_CSS_VARIABLES): it would read as undefined."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/motion/**", "src/**/*.test.{ts,tsx}"],
    forbid:
      "Program:has(JSXAttribute[name.name=/^on(Transition|Animation)End$/]):not(:has(CallExpression[callee.name='useExitDeadline']))",
    message:
      "An exit that waits for onTransitionEnd/onAnimationEnd needs a deadline: run it through useExitDeadline (lib/motion/presence)."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/motion/**", "src/**/*.test.{ts,tsx}"],
    forbid: [
      "Literal[value=/cubic-bezier\\(/]",
      "TemplateElement[value.raw=/cubic-bezier\\(/]",
      "Property[key.name=/^(duration|delay)$/][value.type='Literal'][value.value>0]"
    ].join(", "),
    message:
      "Motion lengths and curves come from lib/motion/tokens.ts (MOTION.*, EASE_*, cubicBezierCss): no literal duration or delay, no cubic-bezier( string."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/theme/palettes.ts", "src/lib/dom/rootRules.ts", "src/**/*.test.{ts,tsx}"],
    forbid:
      "CallExpression[callee.property.name='createElement'][arguments.0.value='style'], NewExpression[callee.name='CSSStyleSheet']",
    message:
      "No runtime stylesheets: an injected <style> is unlayered and overrides every layered rule. Put the rules in a layered CSS file."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/dom/rootRules.ts", "src/**/*.test.{ts,tsx}"],
    forbid:
      "AssignmentExpression > MemberExpression.left[object.property.name='dataset'][property.name=/^(reduceMotion|themeSwitching|paneResizing|corners)$/], UnaryExpression[operator='delete'] > MemberExpression[object.property.name='dataset'][property.name=/^(reduceMotion|themeSwitching|paneResizing|corners)$/]",
    message:
      "Write the <html> switches reduceMotion, themeSwitching, paneResizing and corners through setRootSwitch (lib/dom/rootRules.ts)."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}"],
    forbid: "JSXAttribute[name.name='mode'][value.value='popLayout']",
    message:
      'A child that leaves out of flow goes through PopPresence (components/ui/PopPresence.tsx), not AnimatePresence mode="popLayout".'
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}"],
    forbid: [
      "Literal[value=/\\binfinite\\b/]",
      "TemplateElement[value.raw=/\\binfinite\\b/]",
      "Property[key.name=/^(repeat|iterations)$/][value.name='Infinity']",
      "Property[key.name='animationIterationCount']"
    ].join(", "),
    message:
      "An endless animation lives in a stylesheet, where the hidden-window pause (design/foundation.css, bun run css:loops) covers it; a frame loop uses startPresentedFrames."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid:
      "Program:has(ImportDeclaration[source.value=/styles\\.css$/]):has(CallExpression[callee.name='createRoot']):not(:has(CallExpression[callee.name='installBoardMotion']))",
    message:
      "A renderer entry that loads the app stylesheet boots the motion engine (installBoardMotion())."
  }
];
