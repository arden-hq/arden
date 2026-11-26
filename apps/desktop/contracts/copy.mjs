import {
  explainerFooter,
  explainerGerund,
  explainerLead,
  explainerLimit,
  explainerMessage,
  explainerRestatement,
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
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**", "src/features/onboarding/**"],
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
    ignores: ["src/**/*.test.{ts,tsx}", "src/dev/**", "src/lib/protocolValues/**"],
    forbid: anyText(threeDots),
    message: threeDotsMessage
  }
];
