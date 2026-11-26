import { useRef } from "react";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { UI_ROLE } from "@/stores/message-types";
import { Bubble } from "@/components/layout/MessageContent";
import { RepliesPanel, RepliesPanelItem, RepliesPanelText } from "@/components/layout/RepliesPanel";
import { ReplyCount, ReplyLine, type ReplySide } from "@/components/layout/ReplyLine";
import { useStore } from "@/stores";
import { navigateToMessage } from "@/actions/navigation";
import { lightReplySource } from "@/features/chat/lib/replySource";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";
import { copyText } from "@/lib/desktop/clipboard";
import { contentExcerpt, replyExcerpt } from "@/features/chat/components/replyQuoteText";
import {
  closeReplies,
  selectReplyIndex,
  toggleReplies,
  useOpenRepliesIn
} from "@/stores/reply-index";
import { useMirror } from "@/lib/react/useMirror";

function showOriginal(sessionId: string | null, messageId: string, excerpt: string): void {
  if (!sessionId) return;
  void navigateToMessage(sessionId, messageId);
  const { order, messages } = useStore.getState();
  const rowId = order.find((id) => (messages.get(id)?.sourceMessageId ?? id) === messageId);
  const original =
    rowId === undefined
      ? null
      : document.querySelector(`.board-chat__lane [data-id="${CSS.escape(rowId)}"]`);
  if (original) lightReplySource(original, excerpt);
}

function ReplyQuoteLine({ replyTo, side }: { replyTo: ChatReplyContext; side: ReplySide }) {
  const sessionId = useStore((s) => s.currentSessionId);
  const excerpt = replyExcerpt(replyTo);
  const menuRef = useNativeMenu<HTMLButtonElement>((button) => [
    { id: "show-original", label: "Show original", run: () => button.click() },
    { id: "copy-quote", label: "Copy quote", run: () => void copyText(replyTo.content) }
  ]);
  return (
    <ReplyLine
      excerpt={excerpt}
      side={side}
      menuRef={menuRef}
      onActivate={() => showOriginal(sessionId, replyTo.messageId, excerpt)}
    />
  );
}

export function ReplyLines({
  replyTo,
  side
}: {
  replyTo: ReadonlyArray<ChatReplyContext> | undefined;
  side: ReplySide;
}): React.JSX.Element[] | null {
  if (replyTo === undefined || replyTo.length === 0) return null;
  return replyTo.map((quoted) => (
    <ReplyQuoteLine key={`${quoted.messageId}:${quoted.content}`} replyTo={quoted} side={side} />
  ));
}

export function RepliesCount({
  id,
  side
}: {
  id: string;
  side: ReplySide;
}): React.JSX.Element | null {
  const sessionId = useStore((s) => s.currentSessionId);
  const messageId = useStore((s) => {
    const message = s.messages.get(id);
    return message?.sourceMessageId ?? id;
  });
  const count = useStore((s) => {
    const index = selectReplyIndex(s);
    return index.lastRow.get(messageId) === id ? (index.replies.get(messageId)?.length ?? 0) : 0;
  });
  const openId = useOpenRepliesIn(sessionId);
  if (count === 0 || sessionId === null) return null;
  return (
    <ReplyCount
      count={count}
      side={side}
      open={openId === messageId}
      onToggle={() => toggleReplies(sessionId, messageId)}
    />
  );
}

const NO_REPLIES: readonly string[] = [];

export function RepliesDock({ messageId }: { messageId: string }): React.JSX.Element {
  const sessionId = useStore((s) => s.currentSessionId);
  const panel = useRef<HTMLDivElement>(null);
  const layer = useOverlayLayer(panel, true, closeReplies, { blocksInput: false });
  const rows = useStore((s) => selectReplyIndex(s).replies.get(messageId) ?? NO_REPLIES);
  const gone = rows.length === 0;
  useMirror(gone, (vanished) => {
    if (vanished) closeReplies();
  });
  const origin = useStore((s) => {
    const quoted =
      rows[0] === undefined
        ? undefined
        : selectReplyIndex(s)
            .quotes.get(rows[0])
            ?.find((context) => context.messageId === messageId);
    return quoted === undefined ? "" : replyExcerpt(quoted);
  });
  return (
    <OverlayLayerScope layer={layer}>
      <RepliesPanel ref={panel} origin={origin}>
        {rows.map((id) => (
          <ReplyItem key={id} id={id} sessionId={sessionId} />
        ))}
      </RepliesPanel>
    </OverlayLayerScope>
  );
}

function ReplyItem({ id, sessionId }: { id: string; sessionId: string | null }) {
  const message = useStore((s) => s.messages.get(id));
  if (message === undefined || sessionId === null) return null;
  const mine = message.role === UI_ROLE.user;
  const text = contentExcerpt(message.content, mine ? (message.images?.length ?? 0) : 0);
  return (
    <RepliesPanelItem
      side={mine ? "end" : "start"}
      label={text}
      onOpen={() => void navigateToMessage(sessionId, message.sourceMessageId ?? id, id)}
    >
      <Bubble kind={mine ? "peek-steer" : "peek-answer"}>
        <RepliesPanelText>{text}</RepliesPanelText>
      </Bubble>
    </RepliesPanelItem>
  );
}
