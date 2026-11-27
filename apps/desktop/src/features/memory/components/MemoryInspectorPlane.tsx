import { Skeleton } from "@/components/ui/Skeleton";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import {
  MemoryInspector,
  type MemoryInspectorProps
} from "@/features/memory/components/MemoryInspector";
import type { MemoryInspectorPane } from "@/features/memory/hooks/useMemoryInspector";
import { localWidth } from "@/hooks/useDragWidth";

const CTX_WIDTH = localWidth("arden.desktop.memory.ctxWidth", 296);

export function MemoryInspectorPlane({
  open,
  pane,
  layoutTarget,
  inspector,
  onClose
}: {
  open: boolean;
  pane: MemoryInspectorPane;
  layoutTarget: () => HTMLElement | null;
  inspector: MemoryInspectorProps | null;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <div data-memory-zone="inspector">
      <PeekSurface
        open={open}
        onClose={onClose}
        ariaLabel={pane === "links" ? "Page links" : "Page activity"}
        layer="memory-context"
        className="mw-context"
        flow="plane"
      >
        <div className="mw-context-plane">
          <WorkspaceResizeHandle
            target={layoutTarget}
            cssVar="--mw-ctx-w"
            store={CTX_WIDTH}
            min={240}
            max={480}
            edge="start"
            label="Resize context panel"
            className="max-[900px]:hidden"
          />
          {inspector ? (
            <MemoryInspector {...inspector} pane={pane} onClose={onClose} />
          ) : (
            <Skeleton height="2rem" />
          )}
        </div>
      </PeekSurface>
    </div>
  );
}
