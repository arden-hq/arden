export const INPUT_SIZE = { command: "command", compact: "compact", sm: "sm", md: "md" } as const;
export type InputSize = (typeof INPUT_SIZE)[keyof typeof INPUT_SIZE];

export const INPUT_APPEARANCE = {
  field: "field",
  sentenceNumber: "sentence-number",
  sentenceTime: "sentence-time",
  contained: "contained"
} as const;
export type InputAppearance = (typeof INPUT_APPEARANCE)[keyof typeof INPUT_APPEARANCE];
