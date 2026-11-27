import clsx from "clsx";
import type { ReactElement, ReactNode, Ref } from "react";
import { PopoverPanel } from "@/components/ui/PopoverPanel";
import { Reveal } from "@/components/ui/Reveal";
import { PresenceRise } from "@/components/ui/PresenceRise";
import {
  DISTANCE,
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

const NOTE_CARD_KIND = {
  answer: "answer",
  permission: "permission",
  field: "field",
  pinned: "pinned"
} as const;
type NoteCardKind = (typeof NOTE_CARD_KIND)[keyof typeof NOTE_CARD_KIND];

const NOTE_CARD_CLASS: Record<NoteCardKind, string> = {
  pinned: "min-w-0 grid gap-2 py-2 [&_.feedback-note-actions]:justify-between",
  field:
    "min-w-0 grid pt-2 px-2.5 pb-2.5 [&>.countdown]:mt-1.5 [&>.meta-pair]:flex [&>.meta-pair]:justify-between [&>.meta-pair]:mt-2",
  answer:
    "min-w-0 grid grid-cols-[52px_minmax(0,1fr)] gap-2.5 py-2.5 pe-3 ps-2.5 [&>.shot-image]:mt-0.5",
  permission: "min-w-0 py-3 px-3.5"
};

type NoteCardProps =
  | { kind: typeof NOTE_CARD_KIND.pinned; body: ReactNode; actions?: ReactNode }
  | { kind: Exclude<NoteCardKind, typeof NOTE_CARD_KIND.pinned>; children: ReactNode };

export function NoteCard(props: NoteCardProps): ReactElement {
  if (props.kind === NOTE_CARD_KIND.pinned)
    return (
      <div className={NOTE_CARD_CLASS.pinned} data-note-kind="pinned" data-column="note">
        <div className="min-w-0">{props.body}</div>
        {props.actions && <div data-line="">{props.actions}</div>}
      </div>
    );
  return (
    <div className={NOTE_CARD_CLASS[props.kind]} data-note-kind={props.kind}>
      {props.children}
    </div>
  );
}

export function NoteContent({
  head,
  body,
  actions
}: {
  head: ReactNode;
  body: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <div className="grid gap-y-0.5 min-w-0 [&>*]:min-w-0">
      <div>{head}</div>
      <div className="[font:var(--type-body)] text-ink">{body}</div>
      {actions && <div className="flex gap-3.5 pt-1.5">{actions}</div>}
    </div>
  );
}

const HAND_NOTE_POSE = { ...POSE_PORTALED_POPOVER_IN, y: -DISTANCE.popover } as const;

export function HandNoteHost({ children }: { children: ReactNode }): ReactElement {
  return (
    <PresenceRise
      className="fixed top-4 right-5 w-85 grid gap-2 justify-items-end"
      from={HAND_NOTE_POSE}
      to={HAND_NOTE_POSE}
    >
      {children}
    </PresenceRise>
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
        confirmed && "[--surface-radius:var(--r-shell-square)]"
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
    <Reveal className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 px-0 [&>svg]:text-ok [&>p]:my-0 [&>p]:ps-1 [&>p]:pe-2 [&>p]:[font:var(--type-control)]">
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
    <label className="grid gap-1 [&>span]:text-muted [&>span]:[font:var(--type-meta)]">
      <span>{label}</span>
      {children}
    </label>
  );
}
