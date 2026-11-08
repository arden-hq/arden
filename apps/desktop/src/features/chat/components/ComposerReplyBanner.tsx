import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { HelpCircle, Reply } from "@/components/icons";
import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";
import { ICON } from "@/lib/theme/icons";
import { replyAuthor, replyExcerpt } from "@/features/chat/components/replyQuoteText";

export function ComposerReplyBanner({
  replyTo,
  onCancel
}: {
  replyTo: ChatReplyContext;
  onCancel: () => void;
}) {
  return (
    <ComposerRailItem
      icon={<Reply aria-hidden size={ICON.SM} className="shrink-0 text-muted" />}
      onClose={onCancel}
      closeLabel="Cancel reply"
    >
      <span className="shrink-0 font-medium text-ink-soft">{replyAuthor(replyTo)}</span>
      <span className="min-w-0 truncate" title={replyExcerpt(replyTo)}>
        {replyExcerpt(replyTo)}
      </span>
    </ComposerRailItem>
  );
}

export function ComposerAnswerBanner({ onCancel }: { onCancel: () => void }) {
  return (
    <ComposerRailItem
      icon={<HelpCircle aria-hidden size={ICON.SM} className="shrink-0 text-muted" />}
      onClose={onCancel}
      closeLabel="Stop answering"
    >
      <span className="shrink-0 font-medium text-ink-soft">Answering</span>
    </ComposerRailItem>
  );
}
