export const RELATIVE_SIDE = { before: "before", after: "after" } as const;
export type RelativeSide = (typeof RELATIVE_SIDE)[keyof typeof RELATIVE_SIDE];
