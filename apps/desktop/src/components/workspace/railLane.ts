export const RAIL_LANE = { dot: "dot" } as const;

export type RailLane = (typeof RAIL_LANE)[keyof typeof RAIL_LANE];
