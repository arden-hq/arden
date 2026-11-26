import { useState, type ReactNode } from "react";
import "@/components/layout/navigation.css";

/**
 * The next view fades in on the route token (`.tab-panel-in`, a CSS animation,
 * so it ends on the clock even in a window that draws no frames). An exit
 * animation would keep the leaving copy mounted until its frames ran; in a
 * background window they never ran and the Details panel stacked old copies of
 * its cards.
 */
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
