import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { useRef, useState } from "react";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DiffReview } from "@/components/ui/DiffReview";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { REVIEW_STATE_KIND } from "@/features/memory/hooks/useMemoryEditing";

const REVISION_LABEL_LENGTH = 8;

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
  kind: MemoryEditReviewKind;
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
      const container = sheetRef.current;
      if (container) setStacked(container.clientWidth < 860);
    },
    [],
    { immediate: true }
  );

  const shown = kind === REVIEW_STATE_KIND.conflict ? conflict : undefined;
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
      header={
        shown
          ? {
              title: "Page changed elsewhere",
              meta: path
            }
          : { title: "Review changes", meta: path }
      }
      footer={
        shown ? (
          <>
            <Button aria-label="Back to draft" disabled={pending} onClick={onCancel}>
              Back to draft
            </Button>
            <Button
              variant="primary"
              aria-label="Continue with current page"
              disabled={pending}
              onClick={onRebase}
            >
              Continue with current
            </Button>
          </>
        ) : (
          <>
            <Button disabled={pending} onClick={onCancel}>
              Back to edit
            </Button>
            <Button
              variant="primary"
              aria-label="Apply changes"
              disabled={pending}
              onClick={onApply}
            >
              Apply changes
            </Button>
          </>
        )
      }
    >
      <div
        ref={sheetRef}
        data-memory-edit-review
        className="memory-edit-review__sheet flex min-w-0 flex-col outline-none"
      >
        {shown ? (
          <>
            <p role="status" aria-live="polite" className="sr-only">
              Conflict {reviewId} detected for {path}. Your draft is preserved.
            </p>
            <EdgeScroll look={EDGE_SCROLL_LOOK.conflict} data-inset="review">
              <section
                aria-label="Current page"
                className="flex min-h-[var(--review-pane-height)] min-w-0 flex-col"
              >
                <h2 className="mb-1 text-xs font-semibold text-muted">
                  Current page, rev {shown.currentRevision.slice(0, REVISION_LABEL_LENGTH)}
                </h2>
                <DiffReview
                  before={{ path, content: baseContent }}
                  after={{ path, content: shown.currentContent }}
                  layout="stacked"
                  hideFooter
                />
              </section>
              <section
                aria-label="Your draft"
                className="flex min-h-[var(--review-pane-height)] min-w-0 flex-col"
              >
                <h2 className="mb-1 text-xs font-semibold text-muted">Your draft</h2>
                <DiffReview
                  before={{ path, content: baseContent }}
                  after={{ path, content: draftContent }}
                  layout="stacked"
                  hideFooter
                />
              </section>
            </EdgeScroll>
          </>
        ) : (
          <>
            <p role="status" aria-live="polite" className="sr-only">
              {`Reviewing changes to ${path}, review ${reviewId}`}
            </p>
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

type MemoryEditReviewKind = (typeof REVIEW_STATE_KIND)[keyof typeof REVIEW_STATE_KIND];
