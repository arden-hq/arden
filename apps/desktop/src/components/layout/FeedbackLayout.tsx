import type { ReactElement, ReactNode, Ref } from "react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { DISTANCE, POSE_PORTALED_POPOVER_IN } from "@/lib/motion/tokens";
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
      <div>{body}</div>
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
