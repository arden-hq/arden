export const TEXT_TONE = { bad: "bad", muted: "muted" } as const;
export type TextTone = (typeof TEXT_TONE)[keyof typeof TEXT_TONE];
