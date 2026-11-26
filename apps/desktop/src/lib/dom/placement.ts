export const PLACEMENT = {
  start: "start",
  end: "end",
  center: "center",
  top: "top",
  bottom: "bottom",
  left: "left",
  right: "right"
} as const;

export type InlineEdge = typeof PLACEMENT.start | typeof PLACEMENT.end;
export type BlockEdge = typeof PLACEMENT.top | typeof PLACEMENT.bottom;
export type AxisAlign = typeof PLACEMENT.start | typeof PLACEMENT.center;
