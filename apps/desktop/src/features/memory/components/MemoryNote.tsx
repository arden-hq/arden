import { useCallback, useRef, useState, type RefObject } from "react";
import { FileText } from "@/components/icons";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { ReadingPage } from "@/components/layout/ReadingDocument";
import { SourceTextarea } from "@/components/layout/SourceTextarea";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { DetailPlaceholder } from "@/components/ui/EmptyState";
import { FindBar } from "@/components/ui/FindBar";
import { InlineError } from "@/components/ui/InlineError";
import { ListError } from "@/components/ui/ListColumn";
import { Markdown } from "@/components/ui/Markdown";
import { Properties } from "@/components/ui/Properties";
import { useScrollFade } from "@/components/ui/scrollFade";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import {
  displayTitle,
  stripCites,
  type MemoryArtifactDetail,
  type MemoryArtifactSummary
} from "@/features/memory/lib/memoryModel";
import { LOAD_PHASE, loadView } from "@/lib/data/loadView";
import { clearFindRanges, collectFindRanges, paintFindRanges } from "@/lib/dom/findHighlights";
import { afterFrames } from "@/lib/dom/schedule";
import { splitFrontmatter, type Frontmatter } from "@/lib/markdown/frontmatter";
import { WikiLinkContext, type WikiLinkHandlers } from "@/lib/markdown/wikilink";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useOnMount } from "@/lib/react/useOnMount";
import { useTimeout } from "@/lib/react/useTimeout";
import { useShortcut } from "@/lib/shell/shortcutLayer";

const SYSTEM_PROPS: ReadonlySet<string> = new Set([
  "type",
  "updated",
  "page_id",
  "generated_from_revision",
  "prose_cites"
]);

function withoutTitleHeading(content: string, title: string): string {
  const match = /^\s*#\s+(.+?)\s*(?:\n|$)/.exec(content);
  if (!match?.[1] || match[1].trim().toLocaleLowerCase() !== title.trim().toLocaleLowerCase())
    return content;
  return content.slice(match[0].length).replace(/^\n+/, "");
}

function crumbOf(path: string, fallback: string): string {
  const folders = path.split("/").slice(0, -1);
  return folders.length > 0 ? folders.join(" / ") : fallback;
}

function MemoryFindBar({ scrollerRef }: { scrollerRef: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [total, setTotal] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(
    (value: string, nextActive: number) => {
      const root = scrollerRef.current;
      const ranges = root ? collectFindRanges(root, value.trim()) : [];
      const bounded = ranges.length
        ? ((nextActive % ranges.length) + ranges.length) % ranges.length
        : 0;
      setTotal(ranges.length);
      setActive(bounded);
      const current = ranges[bounded];
      paintFindRanges(ranges, current);
      current?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    },
    [scrollerRef]
  );

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setTotal(0);
    setActive(0);
    clearFindRanges();
  }, []);

  useOnMount(() => () => clearFindRanges());
  useShortcut("findInMemory", (event) => {
    event.preventDefault();
    setOpen(true);
    afterFrames(1, () => inputRef.current?.select());
    return true;
  });

  if (!open) return null;
  return (
    <FindBar
      label="Find in note"
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        refresh(value, 0);
      }}
      count={{ active, total }}
      onStep={(delta) => refresh(query, active + delta)}
      onClose={close}
      inputRef={inputRef}
    />
  );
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
      <EdgeScroll ref={scrollerRef} data-memory-note-scroll look="note">
        <ReadingPage
          kind="read"
          title={title}
          crumb={crumbOf(summary.path, "pages")}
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
              <div className="rounded-card bg-surface-soft px-3 py-2 text-fixed-label leading-[calc(1.25/0.875)] text-muted">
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
            <WikiLinkContext.Provider value={wikiHandlers}>
              <Markdown
                content={withoutTitleHeading(stripCites(content), title)}
                className="max-w-none"
                externalLinkFavicons
              />
            </WikiLinkContext.Provider>
          )}
        </ReadingPage>
      </EdgeScroll>
    </article>
  );
}

export function MemoryEditor({
  path,
  title,
  baseContent,
  value,
  saving,
  error,
  onChange,
  onClose
}: {
  path: string;
  title: string;
  baseContent: string;
  value: string;
  saving: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const scrollerRef = useRef<HTMLElement>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  useScrollFade(scrollerRef, true);
  useEventListener(sourceRef, "keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });

  const { frontmatter, body } = splitFrontmatter(value);
  const hintId = `memory-editor-hint-${path.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const autosize = () => {
    const el = sourceRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useAfterLayout(autosize, [body]);

  useFocusWhen(true, () => {
    sourceRef.current?.focus();
    sourceRef.current?.setSelectionRange(0, 0);
  });
  const reclaim = () => {
    if (document.activeElement === document.body) sourceRef.current?.focus();
  };
  useTimeout(reclaim, 240);
  useTimeout(reclaim, 460);

  return (
    <article
      ref={scrollerRef}
      data-memory-editor
      data-memory-editor-mode="source"
      aria-label={`Edit ${path}`}
      className="mw-scroller scroll-thin h-full"
    >
      <p role="status" aria-live="polite" className="sr-only">
        {saving
          ? `Reviewing ${path}`
          : `Editing ${path}${value !== baseContent ? ", unsaved draft" : ""}`}
      </p>
      <p id={hintId} className="sr-only">
        Cmd/Ctrl+S to review changes, Escape to close
      </p>
      <ReadingPage
        kind="source"
        title={title}
        crumb={
          <>
            {crumbOf(path, "memory")} / <b>{title}</b>
          </>
        }
      >
        <SourceTextarea
          ref={sourceRef}
          place="flow"
          value={body}
          spellCheck
          label={`Markdown source for ${path}`}
          describedBy={hintId}
          onChange={(event) => {
            onChange(frontmatter + event.currentTarget.value);
          }}
        />
        {error && (
          <NoticeSlot kind="memory-editor">
            <InlineError>{error}</InlineError>
          </NoticeSlot>
        )}
      </ReadingPage>
    </article>
  );
}
