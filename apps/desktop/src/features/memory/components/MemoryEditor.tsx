import { useEffect, useRef } from "react";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { InlineError } from "@/components/ui/InlineError";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import { useScrollFade } from "@/components/ui/scrollFade";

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
}) {
  const scrollerRef = useRef<HTMLElement>(null);
  useScrollFade(scrollerRef, true);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const { frontmatter, body } = splitFrontmatter(value);
  const dirty = value !== baseContent;
  const hintId = `memory-editor-hint-${path.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  const autosize = () => {
    const textarea = sourceRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  };

  useEffect(() => {
    autosize();
    sourceRef.current?.focus();
    sourceRef.current?.setSelectionRange(0, 0);
    const reclaim = () => {
      if (document.activeElement === document.body) sourceRef.current?.focus();
    };
    const retries = [window.setTimeout(reclaim, 240), window.setTimeout(reclaim, 460)];
    return () => retries.forEach((timer) => window.clearTimeout(timer));
  }, []);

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
          {saving ? `Reviewing ${path}` : `Editing ${path}${dirty ? " — unsaved draft" : ""}`}
        </p>
        <p id={hintId} className="sr-only">
          Cmd/Ctrl+S to review changes, Escape to close
        </p>
        <div className="mw-page reading-column">
          <p className="mw-note-crumb">
            {path.includes("/") ? path.split("/").slice(0, -1).join(" / ") : "memory"} /{" "}
            <b>{title}</b>
          </p>
          <h1 className="mw-note-title">{title}</h1>
          <textarea
            ref={sourceRef}
            className="mw-editor-textarea"
            value={body}
            spellCheck
            aria-label={`Markdown source for ${path}`}
            aria-describedby={hintId}
            onChange={(event) => {
              onChange(frontmatter + event.currentTarget.value);
              autosize();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }}
          />
          {error && (
            <NoticeSlot kind="memory-editor">
              <InlineError>{error}</InlineError>
            </NoticeSlot>
          )}
        </div>
      </article>
    </>
  );
}
