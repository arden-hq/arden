import { useState, type ReactNode } from "react";
import { TAB_PANEL_KIND, type TabPanelKind } from "@/components/ui/TabPanelsValues";
import "@/components/layout/navigation.css";

export function TabPanels({
  value,
  size,
  children
}: {
  value: string;
  direction?: number;
  axis?: "x" | "y";
  size?: "height" | "fill";
  children: ReactNode;
}): React.JSX.Element {
  const [first] = useState(value);
  const [moved, setMoved] = useState(false);
  if (!moved && value !== first) setMoved(true);
  const entering = moved || value !== first;
  return (
    <div key={value} data-tab-panel-size={size} className={entering ? "tab-panel-in" : undefined}>
      {children}
    </div>
  );
}

const TAB_PANEL_CLASS: Record<TabPanelKind, string> = {
  [TAB_PANEL_KIND.terminal]: "chat-terminal__surface",
  [TAB_PANEL_KIND.agentTerminal]: "chat-agent-terminal",
  [TAB_PANEL_KIND.task]: "task-peek__panel"
};

export function TabPanel({
  id,
  label,
  active,
  kind,
  children
}: {
  id: string;
  label: string;
  active: boolean;
  kind: TabPanelKind;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className={TAB_PANEL_CLASS[kind]}
      data-tab-panel-kind={kind}
      hidden={!active}
      role="tabpanel"
      id={id}
      aria-label={label}
    >
      {children}
    </div>
  );
}
