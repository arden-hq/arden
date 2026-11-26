export const CHIP_SIZE = { sm: "sm", md: "md" } as const;
export type ChipSize = (typeof CHIP_SIZE)[keyof typeof CHIP_SIZE];
