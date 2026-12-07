import {
  approvalWording,
  approvalWordingMessage,
  dotChain,
  dotChainMessage,
  explainerFooter,
  explainerGerund,
  explainerLead,
  explainerLimit,
  explainerMessage,
  explainerRestatement,
  genericButtonLabel,
  genericButtonLabelMessage,
  threeDots,
  threeDotsMessage
} from "../../../tooling/copy-words.mjs";

const anyText = (pattern) =>
  [
    `Literal[value=/${pattern}/]`,
    `TemplateElement[value.raw=/${pattern}/]`,
    `JSXText[value=/${pattern}/]`
  ].join(", ");

const rowName = "/^(hint|sub|subtitle)$/";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**"],
    forbid: [
      anyText(explainerLead),
      anyText(explainerGerund),
      anyText(explainerLimit),
      anyText(explainerFooter),
      `JSXAttribute[name.name=${rowName}] > Literal[value=/${explainerRestatement}/]`,
      `Property[key.name=${rowName}] > Literal[value=/${explainerRestatement}/]`
    ].join(", "),
    message: explainerMessage
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**"],
    forbid: anyText(threeDots),
    message: threeDotsMessage
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**"],
    forbid: [
      `Literal:not([regex])[value=/${dotChain}/]`,
      `TemplateElement[value.raw=/${dotChain}/]`,
      `JSXText[value=/${dotChain}/]`
    ].join(", "),
    message: dotChainMessage
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**"],
    forbid: anyText(approvalWording),
    message: approvalWordingMessage
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**"],
    forbid: [
      `JSXElement[openingElement.name.name="Button"] > JSXText[value=/${genericButtonLabel}/]`,
      `JSXElement[openingElement.name.name="Button"] > JSXExpressionContainer > Literal[value=/${genericButtonLabel}/]`
    ].join(", "),
    message: genericButtonLabelMessage
  }
];
