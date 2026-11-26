export const LIST_ROW_PROPS_SIZING = { fill: "fill", content: "content" } as const;
export type ListRowPropsSizing = (typeof LIST_ROW_PROPS_SIZING)[keyof typeof LIST_ROW_PROPS_SIZING];
