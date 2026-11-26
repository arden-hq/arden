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
import "./feedback-layout.css";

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
    <EdgeScroll
      ref={ref}
      className="feedback-body scroll-frame__body"
      data-column="card"
      data-compact={compact || undefined}
    >
      {children}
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

type NoteCardProps =
  | { kind: typeof NOTE_CARD_KIND.pinned; body: ReactNode; actions?: ReactNode }
  | { kind: Exclude<NoteCardKind, typeof NOTE_CARD_KIND.pinned>; children: ReactNode };

export function NoteCard(props: NoteCardProps): ReactElement {
  if (props.kind === NOTE_CARD_KIND.pinned)
    return (
      <div className="note-card-layout" data-note-kind="pinned" data-column="note">
        <div className="note-card-layout__body">{props.body}</div>
        {props.actions && (
          <div className="note-card-layout__actions" data-line="">
            {props.actions}
          </div>
        )}
      </div>
    );
  return (
    <div className="note-card-layout" data-note-kind={props.kind}>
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
    <div className="note-content-layout">
      <div>{head}</div>
      <div className="note-content-layout__body">{body}</div>
      {actions && <div className="note-content-layout__actions">{actions}</div>}
    </div>
  );
}

const HAND_NOTE_POSE = { ...POSE_PORTALED_POPOVER_IN, y: -DISTANCE.popover } as const;

export function HandNoteHost({ children }: { children: ReactNode }): ReactElement {
  return (
    <PresenceRise className="hand-note" from={HAND_NOTE_POSE} to={HAND_NOTE_POSE}>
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
      className="surface-panel surface-popover feedback-panel scroll-frame"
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
  return <h2 className="feedback-panel__title chat-card-title">{children}</h2>;
}

export function FeedbackSuccess({ children }: { readonly children: ReactNode }): ReactElement {
  return <Reveal className="feedback-success">{children}</Reveal>;
}

export function FeedbackReply({
  label,
  children
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <label className="feedback-reply">
      <span>{label}</span>
      {children}
    </label>
  );
}
