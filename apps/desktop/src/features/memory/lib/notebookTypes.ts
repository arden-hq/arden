import type {
  applyPageEdit,
  getPageHistory,
  getPageLinks,
  MemoryArtifactDetail,
  MemoryArtifactSummary,
  previewPageEdit
} from "@/api/memoryArtifacts";

export type { MemoryArtifactDetail, MemoryArtifactSummary };

export type PageEditPreview = Awaited<ReturnType<typeof previewPageEdit>>;
export type PageEditEvent = Awaited<ReturnType<typeof applyPageEdit>>["event"];
export type PageEditHistory = Awaited<ReturnType<typeof getPageHistory>>;
export type PageLinks = Awaited<ReturnType<typeof getPageLinks>>;
export type MemoryLink = PageLinks["outgoing"][number];
