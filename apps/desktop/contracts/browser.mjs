/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/browser/components/BrowserPane.tsx"],
    require: "CallExpression[callee.name='useResizeObserver']",
    message:
      "The pane re-places its page whenever its own box changes (ResizeObserver), not only on window resize."
  },
  {
    files: ["src/features/browser/components/BrowserPane.tsx"],
    forbid: "JSXIdentifier[name='Globe'], ImportSpecifier[imported.name='Globe']",
    message: "The pane marks a site with SiteMark, never the generic globe."
  }
];
