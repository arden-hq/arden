export const CHOICE_CARD_PRESENTATION = {
  visual: "visual",
  option: "option",
  checklist: "checklist"
} as const;

export type CardPresentation =
  (typeof CHOICE_CARD_PRESENTATION)[keyof typeof CHOICE_CARD_PRESENTATION];
