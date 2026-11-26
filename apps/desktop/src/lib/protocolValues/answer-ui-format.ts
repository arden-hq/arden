import type { Format } from "@arden-hq/answer-ui";

export const FORMAT = {
  number: "number",
  usd: "usd",
  jpy: "jpy",
  percent: "percent",
  text: "text"
} as const satisfies Record<string, Format>;
