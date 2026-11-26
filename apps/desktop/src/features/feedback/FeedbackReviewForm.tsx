import type { Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Collapse } from "@/components/ui/Collapse";
import { CardFoot } from "@/components/ui/CardParts";
import { AttachedImageThumb } from "@/components/ui/AttachedImageThumb";
import { NoteTextarea } from "@/components/ui/NoteField";
import { Input } from "@/components/ui/Input";
import { Edit3, Image } from "@/components/icons";
import { MAX_CAPTURES, type FeedbackDraft } from "./model";
import "@/features/feedback/feedback.css";
import { ICON } from "@/lib/theme/icons";

export function FeedbackReviewForm({
  draft,
  capture,
  image,
  busy,
  bridgeReady,
  sendable,
  placeholder,
  replyOpen,
  setReplyOpen,
  emailField,
  message,
  busyLabel,
  change,
  selectCapture,
  removeCapture,
  takeCapture,
  editCapture
}: {
  draft: FeedbackDraft;
  capture: number;
  image: string | undefined;
  busy: boolean;
  bridgeReady: boolean;
  sendable: boolean;
  placeholder: string;
  replyOpen: boolean;
  setReplyOpen: (open: boolean) => void;
  emailField: Ref<HTMLInputElement>;
  message: Ref<HTMLTextAreaElement>;
  busyLabel: string | undefined;
  change: (patch: Partial<FeedbackDraft>) => void;
  selectCapture: (index: number) => void;
  removeCapture: (index: number) => void;
  takeCapture: () => void;
  editCapture: () => void;
}): React.JSX.Element {
  return (
    <>
      {draft.captures.length > 0 && (
        <div className="feedback-shots" role="group" aria-label="Screenshots">
          {draft.captures.map((shot, index) => (
            <AttachedImageThumb
              key={index}
              src={shot}
              alt={`Screenshot ${index + 1}`}
              removeLabel={`Remove screenshot ${index + 1}`}
              disabled={busy}
              selected={draft.captures.length > 1 && index === capture}
              onSelect={() => selectCapture(index)}
              onRemove={() => removeCapture(index)}
            />
          ))}
        </div>
      )}
      <fieldset disabled={busy}>
        <Collapse open={replyOpen}>
          <label className="feedback-reply">
            <span>Your email, if you want a reply</span>
            <Input
              ref={emailField}
              disabled={busy}
              type="email"
              maxLength={254}
              placeholder="you@example.com"
              value={draft.email}
              onChange={(event) => change({ email: event.target.value })}
            />
          </label>
        </Collapse>
        <NoteTextarea
          disabled={busy}
          ref={message}
          aria-label="Your feedback"
          placeholder={placeholder}
          rows={2}
          maxLength={4000}
          value={draft.comment}
          onChange={(event) => change({ comment: event.target.value })}
        />
      </fieldset>
      <CardFoot
        end={
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={busy || !bridgeReady || !sendable}
          >
            {busy ? busyLabel : "Send"}
          </Button>
        }
      >
        <Button
          iconOnly
          size="xs"
          aria-label={draft.captures.length ? "Take another screenshot" : "Take a screenshot"}
          disabled={busy || !bridgeReady || draft.captures.length >= MAX_CAPTURES}
          onClick={takeCapture}
        >
          <Image size={ICON.SM} />
        </Button>
        {image && (
          <Button
            iconOnly
            size="xs"
            aria-label="Edit screenshot"
            disabled={busy}
            onClick={editCapture}
          >
            <Edit3 size={ICON.SM} />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          active={replyOpen}
          disabled={busy}
          onClick={() => setReplyOpen(!replyOpen)}
        >
          {draft.email.trim() || "Add email"}
        </Button>
      </CardFoot>
    </>
  );
}
