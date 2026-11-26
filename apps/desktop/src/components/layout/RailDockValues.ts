export const RAIL_DOCK_PLACE = { dock: "dock", overlay: "overlay" } as const;
export type RailDockPlace = (typeof RAIL_DOCK_PLACE)[keyof typeof RAIL_DOCK_PLACE];
