import { PeekSurface } from "@/components/workspace/PeekSurface";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { Skeleton } from "@/components/ui/Skeleton";
import { localWidth } from "@/hooks/useDragWidth";
import { INSPECTOR_PANE } from "@/features/memory/components/memoryInspectorPane";
import { MemoryInspector } from "@/features/memory/components/MemoryInspector";

const CTX_WIDTH = localWidth("arden.desktop.memory.ctxWidth", 296);

type InspectorProps = React.ComponentProps<typeof MemoryInspector>;

export function MemoryInspectorPlane({
  open,
  pane,
  layoutTarget,
  inspector,
  onClose
}: {
  open: boolean;
  pane: NonNullable<InspectorProps["activePane"]>;
  layoutTarget: () => HTMLElement | null;
  inspector: Omit<InspectorProps, "activePane" | "onClose"> | null;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <div data-memory-zone="inspector">
      <PeekSurface
        open={open}
        onClose={onClose}
        ariaLabel={pane === INSPECTOR_PANE.links ? "Page links" : "Page activity"}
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
            <MemoryInspector {...inspector} activePane={pane} onClose={onClose} />
          ) : (
            <Skeleton height="2rem" />
          )}
        </div>
      </PeekSurface>
    </div>
  );
}
