import { SourceTextarea } from "@/components/layout/SourceTextarea";
import { ReadingPage } from "@/components/layout/ReadingDocument";
import { useRef } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { InlineError } from "@/components/ui/InlineError";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import { useScrollFade } from "@/components/ui/scrollFade";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useEventListener } from "@/lib/react/useEventListener";
import { KEY } from "@/lib/dom/keys";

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
  useScrollFade(scrollerRef, true);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  useEventListener(sourceRef, "keydown", (event) => {
    if (event.key !== KEY.escape) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  });
  const { frontmatter, body } = splitFrontmatter(value);
  const dirty = value !== baseContent;
  const hintId = `memory-editor-hint-${path.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  const autosize = () => {
    const textarea = sourceRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  };

  useFocusWhen(true, () => {
    autosize();
    sourceRef.current?.focus();
    sourceRef.current?.setSelectionRange(0, 0);
  });
  const reclaim = () => {
    if (document.activeElement === document.body) sourceRef.current?.focus();
  };
  useTimeout(reclaim, 240);
  useTimeout(reclaim, 460);

  return (
    <>
      <article
        ref={scrollerRef}
        data-memory-editor
        data-memory-editor-mode="source"
        aria-label={`Edit ${path}`}
        className="mw-scroller scroll-thin h-full"
      >
        <p role="status" aria-live="polite" className="sr-only">
          {saving ? `Reviewing ${path}` : `Editing ${path}${dirty ? ", unsaved draft" : ""}`}
        </p>
        <p id={hintId} className="sr-only">
          Cmd/Ctrl+S to review changes, Escape to close
        </p>
        <ReadingPage
          kind="source"
          title={title}
          crumb={
            <>
              {path.includes("/") ? path.split("/").slice(0, -1).join(" / ") : "memory"} /{" "}
              <b>{title}</b>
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
              autosize();
            }}
          />
          {error && (
            <NoticeSlot kind="memory-editor">
              <InlineError>{error}</InlineError>
            </NoticeSlot>
          )}
        </ReadingPage>
      </article>
    </>
  );
}
