import { ArtifactMemoryView } from "@/features/memory/components/ArtifactMemoryView";
import "@/features/memory/memory.css";

export function MemorySurface() {
  return (
    <div className="memory-surface absolute inset-0 flex flex-col">
      <div className="flex h-full min-h-0 flex-col">
        <ArtifactMemoryView />
      </div>
    </div>
  );
}
