import { AnimatePresence } from "motion/react";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { CHAT_LIMIT_STATE_KIND } from "@/lib/planLimits";
import { ComposerEditingBanner } from "@/features/chat/components/ComposerEditingBanner";
import { ComposerImageStrip } from "@/features/chat/components/ComposerImageStrip";
import { ComposerLimitBanner } from "@/features/chat/components/ComposerLimitBanner";
import {
  ComposerAnswerBanner,
  ComposerReplyBanner
} from "@/features/chat/components/ComposerReplyBanner";
import { ComposerStatusLine } from "@/features/chat/components/ComposerStatusLine";
import { useChatLimitState } from "@/features/chat/components/useChatLimitState";
import { ComposerTerminalNote } from "@/features/chat/terminal/ComposerTerminalNote";
import { withoutQuote } from "@/features/chat/lib/replyQuotes";

type StripProps = React.ComponentProps<typeof ComposerImageStrip>;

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
    images: StripProps["images"];
    files: StripProps["files"];
    removeImage: StripProps["onRemove"];
    removeFile: StripProps["onRemoveFile"];
  } | null;
  status: { alert: boolean; text: string } | null;
}): React.JSX.Element {
  const limit = useChatLimitState();
  return (
    <>
      <AnimatePresence initial={false}>
        {editing && <ComposerEditingBanner key="editing-banner" onCancel={cancelEdit} />}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {limit.state.kind !== CHAT_LIMIT_STATE_KIND.clear && (
          <ComposerLimitBanner key="limit-banner" state={limit.state} now={limit.now} />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {sessionId !== null && <ComposerTerminalNote key="terminal-note" sessionId={sessionId} />}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {replyTo?.map((quoted, index) => (
          <ComposerReplyBanner
            key={`reply:${quoted.messageId}:${quoted.content}`}
            replyTo={quoted}
            onCancel={() => setReplyTo(withoutQuote(replyTo, index))}
          />
        ))}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {answer.active && <ComposerAnswerBanner key="answer-banner" onCancel={answer.stop} />}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {attachments && (
          <ComposerImageStrip
            key="pending-images"
            images={attachments.images}
            onRemove={attachments.removeImage}
            files={attachments.files}
            onRemoveFile={attachments.removeFile}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {status && (
          <ComposerStatusLine key="attachment-status" alert={status.alert} text={status.text} />
        )}
      </AnimatePresence>
    </>
  );
}
