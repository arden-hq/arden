import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { KEEP_GOING, LIMIT_SETTINGS_CHANGE } from "@arden-hq/protocol/settings";
import { HelpCircle, Hourglass, Reply } from "@/components/icons";
import { AttachedImageThumb } from "@/components/ui/AttachedImageThumb";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { AttachedFileChip } from "@/features/chat/components/AttachedFileChip";
import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";
import { composerSectionMotion } from "@/features/chat/lib/composerMotion";
import { replyExcerpt, withoutQuote } from "@/features/chat/lib/replyQuotes";
import { ComposerTerminalNote } from "@/features/chat/terminal/ComposerTerminalNote";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import {
  CHAT_LIMIT_STATE_KIND,
  chatLimitState,
  resetPhrase,
  windowName,
  type ChatLimitState
} from "@/lib/planLimits";
import { ICON } from "@/lib/theme/icons";
import type { UiMessageImage } from "@/stores";
import type { AttachedFile } from "@/stores/composer-draft";
import { closeLowLimitNote, updatePlanLimits, usePlanLimitsStore } from "@/stores/plan-limits";

export function ComposerBanners({
  sessionId,
  editing,
  cancelEdit,
  replyTo,
  setReplyTo,
  answer,
  attachments,
  status
}: {
  sessionId: string | null;
  editing: boolean;
  cancelEdit: () => void;
  replyTo: ReadonlyArray<ChatReplyContext> | null;
  setReplyTo: (replyTo: ReadonlyArray<ChatReplyContext> | null) => void;
  answer: { active: boolean; stop: () => void };
  attachments: {
    images: UiMessageImage[];
    files: ReadonlyArray<AttachedFile>;
    removeImage: (index: number) => void;
    removeFile: (index: number) => void;
  } | null;
  status: { alert: boolean; text: string } | null;
}): React.JSX.Element {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const settings = usePlanLimitsStore((state) => state.settings);
  const closedLowNote = usePlanLimitsStore((state) => state.closedLowNote);
  const now = useTimeTicker(60_000);
  const rawLimit = chatLimitState(plan, settings, now);
  const limitState: ChatLimitState =
    rawLimit.kind === CHAT_LIMIT_STATE_KIND.low && rawLimit.window.resets_at === closedLowNote
      ? { kind: "clear" }
      : rawLimit;
  const reducedMotion = useReducedMotionConfig();
  const motionProps = composerSectionMotion(reducedMotion);

  return (
    <>
      <AnimatePresence initial={false}>
        {editing && (
          <ComposerRailItem
            key="editing-banner"
            tone="accent"
            onClose={cancelEdit}
            closeLabel="Cancel edit"
          >
            <span className="font-medium">Edit message</span>
          </ComposerRailItem>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {limitState.kind !== CHAT_LIMIT_STATE_KIND.clear &&
          limitState.kind !== CHAT_LIMIT_STATE_KIND.usingCredits && (
            <ComposerLimitBanner key="limit-banner" state={limitState} now={now} />
          )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {sessionId !== null && <ComposerTerminalNote key="terminal-note" sessionId={sessionId} />}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {replyTo?.map((quoted, index) => (
          <ComposerRailItem
            key={`reply:${quoted.messageId}:${quoted.content}`}
            icon={<Reply aria-hidden size={ICON.SM} className="shrink-0 text-muted" />}
            onClose={() => setReplyTo(withoutQuote(replyTo, index))}
            closeLabel="Cancel reply"
          >
            <span className="min-w-0 truncate" title={replyExcerpt(quoted)}>
              {replyExcerpt(quoted)}
            </span>
          </ComposerRailItem>
        ))}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {answer.active && (
          <ComposerRailItem
            key="answer-banner"
            icon={<HelpCircle aria-hidden size={ICON.SM} className="shrink-0 text-muted" />}
            onClose={answer.stop}
            closeLabel="Stop answering"
          >
            <span className="shrink-0 font-medium text-ink-soft">Answering</span>
          </ComposerRailItem>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {attachments && (
          <motion.div
            key="pending-images"
            {...motionProps}
            className="board-composer__images flex flex-wrap items-center gap-2"
          >
            {attachments.images.map((image, index) => (
              <AttachedImageThumb
                key={`${image.data.slice(0, 24)}-${index}`}
                src={`data:${image.mediaType};base64,${image.data}`}
                alt={`Attached image ${index + 1} of ${attachments.images.length}`}
                removeLabel={`Remove attached image ${index + 1} of ${attachments.images.length}`}
                onRemove={() => attachments.removeImage(index)}
              />
            ))}
            {attachments.files.map((file, index) => (
              <AttachedFileChip
                key={file.path}
                name={file.name}
                path={file.path}
                directory={file.entry === "directory"}
                removable
                onClick={() => attachments.removeFile(index)}
                aria-label={`Remove attached file ${file.name}`}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {status && (
          <motion.div key="attachment-status" className="composer-status" {...motionProps}>
            <InlineError
              key={status.alert ? "alert" : "status"}
              tone={status.alert ? "bad" : "muted"}
            >
              {status.text}
            </InlineError>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

type VisibleLimitState = Exclude<ChatLimitState, { kind: "clear" | "using_credits" }>;

function limitSentence(state: VisibleLimitState, now: number): string {
  const name = windowName(state.window);
  const resets = `resets ${resetPhrase(state.window.resets_at, now)}`;
  switch (state.kind) {
    case CHAT_LIMIT_STATE_KIND.low:
      return `${Math.round(state.window.used_percent)}% of the ${name} limit used, ${resets}`;
    case CHAT_LIMIT_STATE_KIND.stopped:
      return `Paused at ${state.limit}% of the ${name} limit, ${resets}`;
    case CHAT_LIMIT_STATE_KIND.goingPast:
      return `Going past ${state.limit}% until ${resetPhrase(state.until, now)}. Available credits can be used after the plan limit.`;
    case CHAT_LIMIT_STATE_KIND.usedUp:
      return `${name.charAt(0).toUpperCase()}${name.slice(1)} limit used up, ${resets}`;
  }
}

function ComposerLimitBanner({ state, now }: { state: VisibleLimitState; now: number }) {
  return (
    <ComposerRailItem
      leading="glyph"
      role="status"
      {...(state.kind === CHAT_LIMIT_STATE_KIND.low && {
        onClose: () => closeLowLimitNote(state.window.resets_at),
        closeLabel: "Hide until the limit resets"
      })}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex min-w-0 flex-[1_1_16rem] items-start gap-1.5">
          <Hourglass
            aria-hidden
            size={ICON.SM}
            className={clsx(
              "shrink-0",
              state.kind === CHAT_LIMIT_STATE_KIND.stopped ||
                state.kind === CHAT_LIMIT_STATE_KIND.usedUp
                ? "text-warn"
                : "text-muted"
            )}
          />
          <span className="min-w-0 text-pretty">{limitSentence(state, now)}</span>
        </span>
        {state.kind === CHAT_LIMIT_STATE_KIND.stopped && (
          <Button
            size="sm"
            onClick={() =>
              void updatePlanLimits([
                {
                  kind: LIMIT_SETTINGS_CHANGE.keepGoing,
                  value: { kind: KEEP_GOING.until, until: state.window.resets_at }
                }
              ])
            }
          >
            {state.window.used_percent >= 100 ? "Use credits" : "Keep going"}
          </Button>
        )}
        {state.kind === CHAT_LIMIT_STATE_KIND.goingPast && (
          <Button
            size="sm"
            variant="quiet"
            onClick={() =>
              void updatePlanLimits([
                { kind: LIMIT_SETTINGS_CHANGE.keepGoing, value: { kind: KEEP_GOING.off } }
              ])
            }
          >
            Stop at {state.limit}%
          </Button>
        )}
      </div>
    </ComposerRailItem>
  );
}
