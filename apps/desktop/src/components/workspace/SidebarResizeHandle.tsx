import {
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_SNAP_POINTS,
  SIDEBAR_SNAP_THRESHOLD_PX
} from "@/stores";
import { prefsWidth } from "@/hooks/useDragWidth";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";

const SIDEBAR_WIDTH = prefsWidth("sidebarWidth");
const SIDEBAR_SNAP = { points: SIDEBAR_SNAP_POINTS, threshold: SIDEBAR_SNAP_THRESHOLD_PX };
const documentRoot = () => document.documentElement;

export function SidebarResizeHandle(): React.JSX.Element {
  return (
    <WorkspaceResizeHandle
      edge="end"
      label="Resize sidebar"
      target={documentRoot}
      cssVar="--sidebar-width"
      min={SIDEBAR_MIN_WIDTH}
      max={SIDEBAR_MAX_WIDTH}
      snap={SIDEBAR_SNAP}
      store={SIDEBAR_WIDTH}
      className="workspace-rail__resize-handle"
    />
  );
}
