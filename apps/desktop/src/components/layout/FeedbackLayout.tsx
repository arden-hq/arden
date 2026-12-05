import clsx from "clsx";
import type { ReactElement, ReactNode, Ref } from "react";
import { PopoverPanel } from "@/components/ui/PopoverPanel";
import { Reveal } from "@/components/ui/Reveal";
import {
  POPOVER_ENTER_TRANSITION,
  POSE_PORTALED_POPOVER_IN,
  POSE_PORTALED_POPOVER_VISIBLE
} from "@/lib/motion/tokens";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

export function FeedbackBody({
  ref,
  compact,
  children
}: {
  ref?: Ref<HTMLDivElement>;
  compact: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <EdgeScroll ref={ref} className="scroll-frame__body overscroll-contain">
      <div
        className={clsx(
          "grid gap-3 [&>form]:grid [&>form]:gap-[inherit] [&>form>.feedback-shots]:pt-1.5 [&>form>fieldset]:grid [&>form>fieldset]:gap-2 [&>form>fieldset]:min-w-0 [&>form>fieldset]:p-0 [&>form>fieldset]:border-0 [&>.card-head-row]:items-center [&>.card-head-row]:min-h-[var(--control-size-xs)] [&_.feedback-shots]:flex [&_.feedback-shots]:flex-wrap [&_.feedback-shots]:gap-2",
          compact ? "py-2" : "pt-3 pb-3.5"
        )}
        data-column="card"
        data-compact={compact || undefined}
      >
        {children}
      </div>
    </EdgeScroll>
  );
}

const PINNED_NOTE_CLASS = "min-w-0 grid gap-2 py-2 [&_.feedback-note-actions]:justify-between";

export function NoteCard({
  body,
  actions
}: {
  kind: "pinned";
  body: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <div className={PINNED_NOTE_CLASS} data-note-kind="pinned" data-column="note">
      <div className="min-w-0">{body}</div>
      {actions && <div data-line="">{actions}</div>}
    </div>
  );
}

export function FeedbackSheet({
  ref,
  confirmed,
  nested,
  reducedMotion,
  children
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly confirmed: boolean;
  readonly nested: boolean;
  readonly reducedMotion: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <PopoverPanel
      ref={ref}
      className={clsx(
        "surface-panel surface-popover scroll-frame fixed z-[var(--z-nested)] right-0 bottom-5 left-0 max-h-[calc(100dvh-4rem)] mx-auto text-ink [&_textarea]:min-h-12 [&_textarea]:max-h-44",
        confirmed && "[--surface-radius:var(--r-card)]"
      )}
      style={
        confirmed
          ? { width: "fit-content", maxWidth: "min(34rem, calc(100vw - 2rem))" }
          : { width: "min(34rem, calc(100vw - 2rem))" }
      }
      data-confirmed={confirmed || undefined}
      data-overlay-depth={nested ? "nested" : "page"}
      data-feedback-ui
      dialog
      aria-label="Feedback"
      initial={reducedMotion ? false : POSE_PORTALED_POPOVER_IN}
      animate={POSE_PORTALED_POPOVER_VISIBLE}
      transition={POPOVER_ENTER_TRANSITION}
    >
      {children}
    </PopoverPanel>
  );
}

export function FeedbackSheetTitle({ children }: { readonly children: ReactNode }): ReactElement {
  return <h2 className="chat-card-title flex items-center gap-1 text-ink">{children}</h2>;
}

export function FeedbackSuccess({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <Reveal className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 px-0 [&>svg]:text-ok [&>p]:my-0 [&>p]:ps-1 [&>p]:pe-2 [&>p]:type-control">
      {children}
    </Reveal>
  );
}

export function FeedbackReply({
  label,
  children
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <label className="grid gap-1 [&>span]:text-muted [&>span]:type-meta">
      <span>{label}</span>
      {children}
    </label>
  );
}
