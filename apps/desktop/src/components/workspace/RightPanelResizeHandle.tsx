import {
  BROWSER_PANE_MAX_WIDTH,
  BROWSER_PANE_MIN_WIDTH,
  BROWSER_PANE_SNAP_POINTS,
  RIGHT_PANEL_SNAP_THRESHOLD_PX
} from "@/stores";
import { prefsWidth } from "@/hooks/useDragWidth";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";

function browserMaxWidth(): number {
  const room = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--browser-pane-room")
  );
  return Math.max(
    BROWSER_PANE_MIN_WIDTH,
    Math.min(BROWSER_PANE_MAX_WIDTH, Number.isFinite(room) ? room : BROWSER_PANE_MAX_WIDTH)
  );
}

const documentRoot = () => document.documentElement;

export function RightPanelResizeHandle(): React.JSX.Element {
  return (
    <WorkspaceResizeHandle
      edge="start"
      target={documentRoot}
      label="Resize browser pane"
      className="browser-pane__resize-handle"
      cssVar="--browser-pane-width"
      min={BROWSER_PANE_MIN_WIDTH}
      max={browserMaxWidth}
      snap={{ points: BROWSER_PANE_SNAP_POINTS, threshold: RIGHT_PANEL_SNAP_THRESHOLD_PX }}
      store={prefsWidth("browserPaneWidth")}
    />
  );
}
