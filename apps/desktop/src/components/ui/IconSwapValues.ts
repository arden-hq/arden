export const ICON_SWAP_STATE = { a: "a", b: "b" } as const;
export type IconSwapState = (typeof ICON_SWAP_STATE)[keyof typeof ICON_SWAP_STATE];
