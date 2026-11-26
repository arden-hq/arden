export const TAB_PANEL_KIND = {
  terminal: "terminal",
  agentTerminal: "agentTerminal",
  task: "task"
} as const;

export type TabPanelKind = (typeof TAB_PANEL_KIND)[keyof typeof TAB_PANEL_KIND];
