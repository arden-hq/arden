export const EDGE_SCROLL_LOOK = {
  plain: "plain",
  peek: "peek",
  picker: "picker",
  transcript: "transcript",
  terminalHistory: "terminalHistory",
  note: "note",
  conflict: "conflict",
  navigation: "navigation",
  rail: "rail",
  memoryRail: "memoryRail",
  logBody: "logBody",
  events: "events",
  dockPage: "dockPage",
  instructionsPreview: "instructionsPreview",
  tabStrip: "tabStrip"
} as const;

export type EdgeScrollLook = (typeof EDGE_SCROLL_LOOK)[keyof typeof EDGE_SCROLL_LOOK];
