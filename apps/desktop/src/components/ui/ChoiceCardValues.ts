export const CHOICE_KIND = { radio: "radio", checkbox: "checkbox" } as const;

export type ChoiceKind = (typeof CHOICE_KIND)[keyof typeof CHOICE_KIND];
