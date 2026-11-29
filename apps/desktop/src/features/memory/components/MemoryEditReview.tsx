import { useRef, useState } from "react";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DiffReview } from "@/components/ui/DiffReview";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { InlineError } from "@/components/ui/InlineError";
import { useResizeObserver } from "@/lib/react/observeLayout";

export interface MemoryConflict {
  currentRevision: string;
  currentContent: string;
}

export function MemoryEditReview({
  kind,
  reviewId,
  path,
  baseContent,
  draftContent,
  conflict,
  pending,
  error,
  onApply,
  onCancel,
  onRebase,
  closing = false,
  onExitComplete
}: {
  kind: "preview" | "conflict";
  reviewId: string;
  path: string;
  baseContent: string;
  draftContent: string;
  conflict?: MemoryConflict | undefined;
  pending: boolean;
  error: string | null;
  onApply: () => void;
  onCancel: () => void;
  onRebase?: () => void;
  closing?: boolean;
  onExitComplete?: () => void;
}): React.JSX.Element {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(true);
  useResizeObserver(
    sheetRef,
    () => {
      if (sheetRef.current) setStacked(sheetRef.current.clientWidth < 860);
    },
    [],
    { immediate: true }
  );

  const shown = kind === "conflict" ? conflict : undefined;
  const conflictPanes = shown
    ? [
        {
          label: "Current page",
          heading: `Current page, rev ${shown.currentRevision.slice(0, 8)}`,
          content: shown.currentContent
        },
        { label: "Your draft", heading: "Your draft", content: draftContent }
      ]
    : [];

  return (
    <Dialog
      open={!closing}
      onClose={onCancel}
      onExited={onExitComplete}
      size="xl"
      fullHeight
      scroll={false}
      disableEscape={pending}
      ariaLabel={shown ? `Three-way conflict for ${path}` : `Review memory edit for ${path}`}
      header={{ title: shown ? "Page changed elsewhere" : "Review changes", meta: path }}
      footer={
        <>
          <Button
            aria-label={shown ? "Back to draft" : undefined}
            disabled={pending}
            onClick={onCancel}
          >
            {shown ? "Back to draft" : "Back to edit"}
          </Button>
          <Button
            variant="primary"
            aria-label={shown ? "Continue with current page" : "Apply changes"}
            disabled={pending}
            onClick={shown ? onRebase : onApply}
          >
            {shown ? "Continue with current" : "Apply changes"}
          </Button>
        </>
      }
    >
      <div
        ref={sheetRef}
        data-memory-edit-review
        className="memory-edit-review__sheet flex min-w-0 flex-col outline-none"
      >
        <p role="status" aria-live="polite" className="sr-only">
          {shown
            ? `Conflict ${reviewId} detected for ${path}. Your draft is preserved.`
            : `Reviewing changes to ${path}, review ${reviewId}`}
        </p>
        {shown ? (
          <EdgeScroll look="conflict" data-inset="review">
            {conflictPanes.map((pane) => (
              <section
                key={pane.label}
                aria-label={pane.label}
                className="flex min-h-[var(--review-pane-height)] min-w-0 flex-col"
              >
                <h2 className="mb-1 text-fixed-metadata leading-[calc(1/0.75)] font-semibold text-muted">
                  {pane.heading}
                </h2>
                <DiffReview
                  before={{ path, content: baseContent }}
                  after={{ path, content: pane.content }}
                  layout="stacked"
                  hideFooter
                />
              </section>
            ))}
          </EdgeScroll>
        ) : (
          <>
            <div className="memory-edit-review__body min-w-0 flex-1" data-inset="review">
              <DiffReview
                before={{ path, content: baseContent }}
                after={{ path, content: draftContent }}
                interactionDisabled={pending}
                layout={stacked ? "stacked" : "split"}
                hideFooter
              />
            </div>
            {error && (
              <NoticeSlot kind="memory-review">
                <InlineError>{error}</InlineError>
              </NoticeSlot>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
