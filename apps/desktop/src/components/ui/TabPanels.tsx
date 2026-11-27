import { useState, type ReactNode } from "react";
import clsx from "clsx";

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
    <div
      key={value}
      data-tab-panel-size={size}
      className={clsx(
        entering && "tab-panel-in",
        size === "height" && "h-full",
        size === "fill" && "relative size-full"
      )}
    >
      {children}
    </div>
  );
}

const TAB_PANEL_CLASS: Record<TabPanelKind, string> = {
  ["terminal"]:
    "chat-terminal__surface absolute inset-0 flex flex-col px-4 pb-2.5 max-[600px]:px-2 hidden:hidden",
  ["agentTerminal"]: "chat-agent-terminal absolute inset-0 flex flex-col min-h-0 hidden:hidden",
  ["task"]:
    "task-peek__panel hidden:hidden [&>*+*]:mt-3.5 [&>*+*]:border-t [&>*+*]:border-line [&>*+*]:pt-3.5 [&>[role=alert]]:border-t-0 [&>[role=alert]]:pt-0"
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

export type TabPanelKind = "terminal" | "agentTerminal" | "task";
