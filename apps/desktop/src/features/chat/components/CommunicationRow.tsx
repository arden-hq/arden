import { useCallback, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  SESSION_FORK,
  SESSION_PARENT,
  THREAD_SOURCE,
  nameText,
  type SessionListItem
} from "@arden-hq/protocol/sessions";
import { navigateToSession } from "@/actions/navigation";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { Reply } from "@/components/icons";
import { ChatSourceContext } from "@/components/layout/ChatSourceContext";
import { BareButton } from "@/components/ui/Button";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { Marker, MarkerContent } from "@/components/ui/Marker";
import { Portal } from "@/components/ui/Portal";
import { messageSegmentKey, type MessageSegment } from "@/domain/chat/messageSegments";
import type { SenderRun as SenderRunBlock } from "@/domain/chat/senderRuns";
import { Message } from "@/features/chat/components/Message";
import { TurnGroup } from "@/features/chat/components/TurnGroup";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";
import type { ChatGapKind } from "@/features/chat/lib/chatVirtualizer";
import { forkClockTime, forkedParentName } from "@/features/chat/lib/messageShared";
import {
  replyToSelection,
  selectionReplyTarget,
  type SelectionReplyTarget
} from "@/features/chat/lib/selectionReply";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { after } from "@/lib/dom/schedule";
import type { ScrollEngine } from "@/lib/dom/scrollEngineTypes";
import { useEventListener } from "@/lib/react/useEventListener";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { selectSettledSession, sessionById } from "@/stores/session-sets";

export function ForkedFromRow(): React.JSX.Element | null {
  const session = useStore(selectSettledSession);
  const sessions = useStore((s) => s.sessions);
  const fork = session?.fork;
  const parent = session?.parent;
  if (!fork || fork.kind !== SESSION_FORK.fork || !parent || parent.kind === SESSION_PARENT.none)
    return null;
  const parentId = parent.session_id;
  return (
    <ChatSourceContext
      placement="transcript"
      time={forkClockTime(fork.at)}
      source={{ kind: "fork", parentName: forkedParentName(sessions, parentId) }}
      onJump={() =>
        void navigateToSession(parentId, { around: fork.turn_id, focusMessageId: fork.turn_id })
      }
    />
  );
}

const openedDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

const threadSourceId = (session: SessionListItem | null | undefined): string | undefined =>
  session === undefined || session === null || session.thread_source.kind === THREAD_SOURCE.none
    ? undefined
    : session.thread_source.session_id;

export function ThreadFromRow(): React.JSX.Element | null {
  const session = useStore(selectSettledSession);
  const sourceName = useStore((s) => {
    const sourceId = threadSourceId(session);
    const found = sourceId === undefined ? undefined : sessionById(s.sessions, sourceId);
    return found === undefined ? undefined : nameText(found.name)?.trim();
  });
  const carriesSource = useStore((s) => {
    const sourceId = threadSourceId(session);
    if (sourceId === undefined) return false;
    return s.order.some((id) => {
      const message = s.messages.get(id);
      return message?.role === UI_ROLE.user && message.forwardedFrom?.sessionId === sourceId;
    });
  });
  const source = session?.thread_source;
  if (!session || !source || source.kind === THREAD_SOURCE.none || carriesSource) return null;
  const name = sourceName || "its chat";
  return (
    <div className="chat-relation" role="note">
      <Reply size={ICON.XS} aria-hidden />
      <span>From</span>
      {source.kind === THREAD_SOURCE.gone ? (
        <span className="chat-relation__name">{name}</span>
      ) : (
        <DestinationLink
          destinationRef={{ kind: "session", session_ref: source.session_ref }}
          href={`arden:session/${source.session_ref}`}
          className="chat-relation__name"
        >
          {name}
        </DestinationLink>
      )}
      <span>{openedDay.format(new Date(session.started_at))}</span>
    </div>
  );
}

export function ChatRow({
  rowKey,
  dataIndex,
  gap,
  joinAbove,
  joinBelow,
  observe,
  measure,
  children
}: {
  readonly rowKey: string;
  readonly dataIndex: number;
  readonly gap: ChatGapKind;
  readonly joinAbove: boolean;
  readonly joinBelow: boolean;
  readonly observe: ScrollEngine["observe"];
  readonly measure: (node: HTMLDivElement | null) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      observe(rowKey, node);
      measure(node);
      if (node === null) return;
      const stop = observeChatSurfaceBoundaries(node);
      return () => {
        stop();
        observe(rowKey, null);
      };
    },
    [measure, observe, rowKey]
  );
  return (
    <div
      ref={attach}
      data-index={dataIndex}
      data-scroll-key={rowKey}
      data-gap={gap}
      data-join-above={joinAbove || undefined}
      data-join-below={joinBelow || undefined}
      className="chat-row"
    >
      {children}
    </div>
  );
}

export function TranscriptRun({
  run,
  segments
}: {
  run: SenderRunBlock;
  segments: readonly MessageSegment[];
}): (React.JSX.Element | null)[] {
  return run.indexes.map((at) => {
    const segment = segments[at];
    if (!segment) return null;
    if (segment.turnId !== null) {
      return (
        <TurnGroup
          key={messageSegmentKey(segment)}
          turnId={segment.turnId}
          userId={segment.userId}
          childIds={segment.childIds}
        />
      );
    }
    return (
      <div key={messageSegmentKey(segment)} className="contents">
        {segment.childIds.map((id) => (
          <Message key={id} id={id} />
        ))}
      </div>
    );
  });
}

export function TurnBoundary({
  turnKey,
  children
}: {
  turnKey: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ErrorBoundary
      label={`transcript turn ${turnKey}`}
      resetKey={turnKey}
      fallback={(_error, reset) => (
        <Marker as="button" type="button" className="py-1 hover:text-ink" onClick={reset}>
          <MarkerContent>This turn couldn’t render. Retry</MarkerContent>
        </Marker>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

export function SelectionReplyPill({
  scrollRef
}: {
  scrollRef: RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const held = useRef<SelectionReplyTarget | null>(null);
  const pill = useRef<HTMLButtonElement>(null);
  useOverlayFootprint(pill, spot !== null);
  const clear = () => {
    held.current = null;
    setSpot(null);
  };
  const place = () => {
    const target = selectionReplyTarget();
    if (!target) return clear();
    const first = target.range.getClientRects()[0] ?? target.range.getBoundingClientRect();
    if (first.width === 0 && first.height === 0) return clear();
    held.current = { range: target.range.cloneRange(), messageId: target.messageId };
    setSpot({ x: first.left, y: first.top });
  };
  useEventListener(document, "mouseup", () => {
    after(0, place);
  });
  useEventListener(document, "selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) clear();
  });
  useEventListener(
    document,
    "scroll",
    (event) => {
      if (held.current && event.target === scrollRef.current) place();
    },
    { capture: true, passive: true }
  );
  if (!spot) return null;
  const left = Math.min(Math.max(8, spot.x), window.innerWidth - 38);
  const top = Math.max(8, spot.y - 38);
  return (
    <Portal>
      <BareButton
        ref={pill}
        className="fixed z-[var(--z-sheet)] w-7.5 h-[var(--control-size-md)] grid place-items-center rounded-control text-ink bg-card shadow-[0_0_0_1px_var(--line-strong),var(--shadow-3),0_10px_30px_-10px_var(--shade-60)] cursor-default hover:bg-[color-mix(in_oklab,var(--card)_90%,var(--ink))] animate-fade-in"
        style={{ left, top }}
        title="Reply to these words"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const current = held.current;
          clear();
          replyToSelection(current);
        }}
      >
        <Reply aria-hidden size={ICON.MD} />
      </BareButton>
    </Portal>
  );
}
