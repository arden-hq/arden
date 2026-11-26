import { setDragPayload } from "@/lib/dom/drag";
import { entityHref } from "@/lib/navigation/entityReferences";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { displayTitle } from "@/features/memory/lib/workspaceTree";

export function memoryDrag(artifact: Pick<MemoryArtifactSummary, "path" | "title">): {
  draggable: true;
  onDragStart: (event: React.DragEvent) => void;
} {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      const label = displayTitle(artifact);
      setDragPayload(
        event.dataTransfer,
        [{ kind: "ref", label, href: entityHref("memory", artifact.path) }],
        label
      );
    }
  };
}
