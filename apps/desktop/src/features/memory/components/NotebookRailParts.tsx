import { normalizeSearchText } from "@/features/memory/lib/notebookRailModel";
import { setDragPayload } from "@/lib/dom/drag";
import { entityHref } from "@/lib/navigation/entityReferences";
import { type ReactNode } from "react";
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

export function highlight(title: string, word: string | undefined): ReactNode {
  if (!word) return title;
  const index = normalizeSearchText(title).indexOf(word);
  if (index < 0) return title;
  return (
    <>
      {title.slice(0, index)}
      <b className="memory-search__hit">{title.slice(index, index + word.length)}</b>
      {title.slice(index + word.length)}
    </>
  );
}
