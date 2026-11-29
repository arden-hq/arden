const unavailable = "/disabled:opacity-|opacity-\\[0?\\.4\\d*\\]/";

const ring = "/focus(-visible)?:(ring|outline(?!-none))/";

const radius =
  "/(^|\\s)([\\w-]+:)*rounded(-(t|b|l|r|tl|tr|bl|br|s|e|ss|se|es|ee))?(-(xs|sm|md|lg|xl|2xl|3xl|4xl)|-\\[var\\(--r-\\w+\\)\\]|-\\[\\d[^\\]]*\\]|\\s|$)(?<!^rounded)/";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid: `Literal[value=${radius}], TemplateElement[value.raw=${radius}]`,
    message:
      "Corners use the named rungs from design/tokens.css (rounded-control, rounded-card, rounded-mark, ...), never bare `rounded`, a stock size or rounded-[var(--r-x)]."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid: `Literal[value=${unavailable}], TemplateElement[value.raw=${unavailable}]`,
    message:
      "A disabled control is dimmed by --opacity-disabled in design/base.css (:disabled or aria-disabled); do not write another opacity."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid: `Literal[value=${ring}], TemplateElement[value.raw=${ring}]`,
    message:
      "Focus is one ring: the global :focus-visible rule, or shadow-[var(--focus-ring)] / --focus-ring-inset; no outline or ring utilities."
  }
];
