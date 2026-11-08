import { ArtifactCache } from "@/features/memory/lib/artifactCache";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { createReadCache } from "@/lib/data/readCache";

export const memoryDocuments = new ArtifactCache();

export interface MemoryIndex {
  readonly artifacts: MemoryArtifactSummary[];
  readonly directories: string[];
}
export const memoryIndexCache = createReadCache<MemoryIndex>();
