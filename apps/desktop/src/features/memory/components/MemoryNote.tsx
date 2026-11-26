import { useRef } from "react";
import { LOAD_PHASE, loadView } from "@/lib/data/loadView";
import { FileText } from "@/components/icons";
import { Markdown } from "@/components/ui/Markdown";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import { DetailPlaceholder } from "@/components/ui/EmptyState";
import { ListError } from "@/components/ui/ListColumn";
import { WikiLinkContext, type WikiLinkHandlers } from "@/lib/markdown/wikilink";
import { MemoryFindBar } from "@/features/memory/components/MemoryFindBar";
import { ReadingDocument } from "@/components/layout/ReadingDocument";
import { Properties } from "@/components/ui/Properties";
import type { Frontmatter } from "@/lib/markdown/frontmatter";
import { stripCites } from "@/features/memory/lib/format";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary
} from "@/features/memory/lib/notebookTypes";
import { displayTitle } from "@/features/memory/lib/workspaceTree";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";

const SYSTEM_PROPS: ReadonlySet<string> = new Set([
  "type",
  "updated",
  "page_id",
  "generated_from_revision",
  "prose_cites"
]);

function withoutTitleHeading(content: string, title: string): string {
  const match = /^\s*#\s+(.+?)\s*(?:\n|$)/.exec(content);
  const heading = match?.[1];
  if (
    match === null ||
    heading === undefined ||
    heading.trim().toLocaleLowerCase() !== title.trim().toLocaleLowerCase()
  )
    return content;
  return content.slice(match[0].length).replace(/^\n+/, "");
}

function crumbOf(path: string): string {
  const folders = path.split("/").slice(0, -1);
  return folders.length > 0 ? folders.join(" / ") : "pages";
}

export function MemoryNote({
  summary,
  detail,
  listLoading,
  contentLoading,
  contentNotice,
  contentError,
  wikiHandlers,
  onFrontmatterChange,
  onRetry
}: {
  summary: MemoryArtifactSummary | null;
  detail: MemoryArtifactDetail | null;
  listLoading: boolean;
  contentLoading: boolean;
  contentNotice: string | null;
  contentError: string | null;
  wikiHandlers: WikiLinkHandlers;
  onFrontmatterChange?: ((next: Frontmatter) => void) | undefined;
  onRetry: () => void;
}): React.JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listSlot = useLoadingSlot(!summary && listLoading);
  const noteSlot = useLoadingSlot(
    summary !== null && !contentError && (contentLoading || detail === null) && !detail?.content
  );

  if (!summary) {
    return (
      <div className="relative flex h-full min-h-0 flex-col">
        {listLoading ? (
          <LoadingMark shown={listSlot.shown} label="Loading Memory…" fill />
        ) : (
          <DetailPlaceholder icon={FileText}>Nothing selected</DetailPlaceholder>
        )}
      </div>
    );
  }

  const title = displayTitle(summary);
  const content = detail?.content ?? "";

  const noteView = loadView({
    error: Boolean(contentError) && !content,
    loading: (contentLoading || noteSlot.holding || detail === null) && !content
  });
  return (
    <article
      data-memory-note-path={summary.path}
      tabIndex={-1}
      className="relative flex h-full min-h-0 flex-col outline-none"
    >
      <MemoryFindBar scrollerRef={scrollerRef} />
      <EdgeScroll ref={scrollerRef} data-memory-note-scroll look={EDGE_SCROLL_LOOK.note}>
        <div className="mw-page reading-column">
          <div className="mw-note-crumb" data-memory-note-crumb>
            {crumbOf(summary.path)}
          </div>
          <ReadingDocument
            heading={<h1 className="mw-note-title">{title}</h1>}
            properties={
              detail && (
                <Properties
                  frontmatter={detail.frontmatter}
                  hidden={SYSTEM_PROPS}
                  editable={onFrontmatterChange != null}
                  onChange={onFrontmatterChange}
                />
              )
            }
            notice={
              contentNotice && (
                <div className="rounded-card bg-surface-soft px-3 py-2 text-sm text-muted">
                  {contentNotice}
                </div>
              )
            }
          >
            {noteView === LOAD_PHASE.error && contentError && (
              <ListError title="Couldn’t load this note" message={contentError} onRetry={onRetry} />
            )}
            {noteView === LOAD_PHASE.loading && (
              <LoadingMark shown={noteSlot.shown} label="Loading the note…" block />
            )}
            {noteView === LOAD_PHASE.ready && (
              <>
                <WikiLinkContext.Provider value={wikiHandlers}>
                  <Markdown
                    content={withoutTitleHeading(stripCites(content), title)}
                    className="max-w-none"
                    externalLinkFavicons
                  />
                </WikiLinkContext.Provider>
              </>
            )}
          </ReadingDocument>
        </div>
      </EdgeScroll>
    </article>
  );
}
