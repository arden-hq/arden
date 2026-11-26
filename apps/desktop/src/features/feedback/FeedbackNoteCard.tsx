import { ICON } from "@/lib/theme/icons";
import { useRef } from "react";
import { NoteCard } from "@/components/layout/FeedbackLayout";
import { NoteTextarea } from "@/components/ui/NoteField";
import { Button } from "@/components/ui/Button";
import { CornerDownLeft, Trash2 } from "@/components/icons";
import { placementOf } from "./capture";
import type { FeedbackNote } from "./model";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

export function FeedbackNoteCard({
  note,
  number,
  active,
  disabled,
  onActivate,
  onChange,
  onRemove,
  onDone
}: {
  note: FeedbackNote;
  number: number;
  active: boolean;
  disabled?: boolean | undefined;
  onActivate: () => void;
  onChange: (comment: string) => void;
  onRemove: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const field = useRef<HTMLTextAreaElement>(null);
  useFocusWhen(active, () => {
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  });
  const place = placementOf(note.region);
  return (
    <div
      className="feedback-note"
      data-feedback-ui
      data-active={active || undefined}
      data-place={place.where}
      data-escape-scope
      style={{ left: `${place.x * 100}%`, top: `${place.y * 100}%` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <NoteCard
        kind="pinned"
        body={
          active ? (
            <NoteTextarea
              ref={field}
              aria-label={`Comment ${number}`}
              placeholder="What’s wrong here?"
              rows={2}
              maxLength={1000}
              disabled={disabled}
              value={note.comment}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === KEY.escape) {
                  event.preventDefault();
                  event.stopPropagation();
                  onDone();
                  return;
                }
                if (
                  event.key === KEY.enter &&
                  !event.shiftKey &&
                  !event.metaKey &&
                  !event.ctrlKey
                ) {
                  event.preventDefault();
                  onDone();
                }
              }}
            />
          ) : (
            <Button variant="bare" className="feedback-note-read" onClick={onActivate}>
              {note.comment.trim() || <span className="feedback-note-empty">Add a comment</span>}
            </Button>
          )
        }
        actions={
          active && (
            <div className="feedback-note-actions arden-icon-row">
              <Button
                iconOnly
                size="2xs"
                aria-label={`Remove comment ${number}`}
                disabled={disabled}
                onClick={onRemove}
              >
                <Trash2 size={ICON.XS} />
              </Button>
              <Button
                iconOnly
                size="2xs"
                iconTone="primary"
                title="Save this comment (Return)"
                aria-label={`Save comment ${number}`}
                disabled={disabled || !note.comment.trim()}
                onClick={onDone}
              >
                <CornerDownLeft size={ICON.XS} />
              </Button>
            </div>
          )
        }
      />
    </div>
  );
}
