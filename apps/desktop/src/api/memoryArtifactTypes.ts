import { type WikiDiffBase, type WikiPageChat, type WikiRestoreSide } from "@/api/wiki";
import { type Frontmatter } from "@/lib/markdown/frontmatter";

export const PAGE_EDIT_EVENT_DIFF_KIND = { inline: "inline", revision: "revision" } as const;

export interface PageEditPreview {
  id: string;
  path: string;
  baseRevision: string;
  resultRevision: string;
  patch: string;
}

export interface PageEditEvent {
  id: string;
  occurredAt: string;
  sequence: number;
  actor: string;
  reason: string;
  path: string;
  restorable: ReadonlyArray<WikiRestoreSide>;
  diff:
    | { kind: typeof PAGE_EDIT_EVENT_DIFF_KIND.inline; patch: string }
    | {
        kind: typeof PAGE_EDIT_EVENT_DIFF_KIND.revision;
        pageId: string;
        base: WikiDiffBase;
        target: string;
        addedLines: number;
        removedLines: number;
      };
}

export interface PageEditHistory {
  events: PageEditEvent[];
  total: number;
  limit: number;
  nextBeforeSequence: number | null;
}

export interface MemoryLink {
  sourcePath: string;
  target: string;
  display: string;
  heading: string | null;
  context: string;
  line: number;
  column: number;
  status: MemoryLinkStatus;
  resolvedPath: string | null;
  sourceRevision: string;
}

export const MEMORY_LINK_STATUS = { resolved: "resolved", unresolved: "unresolved" } as const;
type MemoryLinkStatus = (typeof MEMORY_LINK_STATUS)[keyof typeof MEMORY_LINK_STATUS];

export interface PageLinks {
  path: string;
  revision: string;
  stale: boolean;
  outgoing: MemoryLink[];
  backlinks: MemoryLink[];
  cameFrom: ReadonlyArray<WikiPageChat>;
  unlinked: Array<{ sourcePath: string; context: string }>;
  totalOutgoing: number;
  totalBacklinks: number;
  limit: number;
  offset: number;
}

export interface MemoryArtifactSummary {
  aliases: readonly string[];
  path: string;
  title: string;
  directory: string;
  snippet: string | null;
  summary: string | null;
  revision: string | null;
  editable: boolean;
  updatedAt: string | null;
  createdAt: string | null;
  pageId?: string;
  repositoryHead?: string | null;
}

export interface MemoryArtifactDetail extends Omit<MemoryArtifactSummary, "revision"> {
  revision: string;
  content: string;
  editableContent: string | null;
  frontmatter: Frontmatter;
}

export interface MemoryArtifactSummariesResponse {
  artifacts: MemoryArtifactSummary[];
  directories: string[];
}

export interface MemoryArtifactDetailResponse {
  artifact: MemoryArtifactDetail;
}
