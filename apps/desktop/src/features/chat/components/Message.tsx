import clsx from "clsx";
import { memo, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { nameText } from "@arden-hq/protocol/sessions";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { DoneActionCards } from "@/components/domain/DoneActionCards";
import { Plug, Reply } from "@/components/icons";
import { Card } from "@/components/layout/Layout";
import { ClampedText } from "@/components/ui/ClampedText";
import { Markdown } from "@/components/ui/Markdown";
import { connectionDoneAction } from "@/domain/approval/doneAction";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { bareChatRefs, handoffSource, linkChatRefs } from "@/domain/chat/handoff";
import { hasSenderRow, isInternalWork } from "@/domain/chat/senders";
import { AssistantMessage } from "@/features/chat/components/AssistantMessage";
import { AnsweredAsk } from "@/features/chat/components/ChatQuestions";
import { SenderRow } from "@/features/chat/components/SenderRow";
import { ErrorMessage, StatusMessage } from "@/features/chat/components/SimpleMessages";
import { UserMessage } from "@/features/chat/components/UserMessage";
import { WorkEvidence } from "@/features/chat/components/WorkflowWork";
import { entryAnimation, useMessage, useRoleMessage } from "@/features/chat/lib/messageShared";
import { formatMessageTime } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { steeredAnswerId, transcriptDisplayMeta } from "@/stores/transcript-display";

const NO_NAMES: readonly string[] = [];

export function Message({
  id,
  isFinal = true
}: {
  id: string;
  isFinal?: boolean;
}): React.JSX.Element | null {
  const role = useStore((s) => s.messages.get(id)?.role);
  const sender = useStore((s) => hasSenderRow(s.messages.get(id)));
  const internal = useStore((s) => isInternalWork(s.messages.get(id)));
  const answered = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === UI_ROLE.user && steeredAnswerId(message) !== null;
  });
  const handoff = useStore((s) => handoffSource(s.messages.get(id)) !== null);
  const connection = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === UI_ROLE.user && message.connection !== null;
  });
  if (internal) return null;
  if (connection) return <ConnectionRow id={id} />;
  if (handoff) return <HandoffMessage id={id} />;
  if (answered) return <AnsweredAsk id={id} />;
  if (sender) return <SenderRow id={id} />;
  if (!role) return null;
  switch (role) {
    case UI_ROLE.user:
      return <UserMessage id={id} />;
    case UI_ROLE.automation:
      return <SenderRow id={id} />;
    case UI_ROLE.assistant:
      return <AssistantMessage id={id} isFinal={isFinal} />;
    case UI_ROLE.reasoning:
    case UI_ROLE.todo:
      return null;
    case UI_ROLE.activity:
      return <ActivityMessage id={id} />;
    case UI_ROLE.error:
      return <ErrorMessage id={id} />;
    case UI_ROLE.status:
      return <StatusMessage id={id} />;
  }
}

const ActivityMessage = memo(function ActivityMessage({ id }: { id: string }) {
  const sessionId = useStore((state) => state.currentSessionId);
  const message = useRoleMessage(id, UI_ROLE.activity);
  if (!message) return null;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>
      <WorkEvidence items={message.activity.items} sessionId={sessionId} messageId={id} />
    </ChatGroupSource>
  );
});

function ConnectionRow({ id }: { id: string }) {
  const message = useRoleMessage(id, UI_ROLE.user);
  const connection = message?.connection;
  if (message === undefined || connection == null) return null;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>
      <DoneActionCards
        glyph={<Plug aria-hidden />}
        actions={[connectionDoneAction(connection)]}
        fresh={entryAnimation(message, "board-arrive") !== undefined}
      />
    </ChatGroupSource>
  );
}

function HandoffMessage({ id }: { id: string }) {
  const message = useMessage(id);
  const source = handoffSource(message);
  const content = message?.content ?? "";
  const refs = useMemo(() => {
    const found = new Set(bareChatRefs(content));
    if (source !== null) found.add(source.sessionRef);
    return found;
  }, [content, source]);
  const named = useStore(
    useShallow((s) =>
      refs.size === 0
        ? NO_NAMES
        : s.sessions.flatMap((row) => {
            const name = nameText(row.name)?.trim();
            return row.public_ref != null && name && refs.has(row.public_ref)
              ? [row.public_ref, name]
              : [];
          })
    )
  );
  const titles = useMemo(() => {
    const byRef = new Map<string, string>();
    for (let i = 0; i + 1 < named.length; i += 2) {
      const ref = named[i];
      const name = named[i + 1];
      if (ref !== undefined && name !== undefined) byRef.set(ref, name);
    }
    return byRef;
  }, [named]);
  const linked = useMemo(() => linkChatRefs(content, (ref) => titles.get(ref)), [content, titles]);
  if (!message || source === null) return null;
  const sourceName = titles.get(source.sessionRef) ?? source.displayName ?? "another chat";
  const at = message.turn?.startedAt;
  return (
    <article
      className={clsx(
        "grid grid-cols-[minmax(0,1fr)] min-w-0 mb-3 justify-self-start max-w-[var(--bubble-measure)]",
        entryAnimation(message, "animate-fade-in")
      )}
      data-id={id}
      data-source-index={message.sourceIndex}
    >
      <Card>
        <div
          className="flex flex-wrap items-center gap-x-1.5 gap-y-1 py-0 mb-2 [font:var(--type-meta)] text-muted [&_svg]:flex-none"
          role="note"
        >
          <Reply size={ICON.XS} aria-hidden />
          <span>From</span>
          <DestinationLink
            destinationRef={{ kind: "session", session_ref: source.sessionRef }}
            href={`arden:session/${source.sessionRef}`}
            className="font-medium"
          >
            {sourceName}
          </DestinationLink>
          {at !== undefined && <span>{formatMessageTime(at)}</span>}
        </div>
        <div>
          <ClampedText lines={5} className="leading-[var(--leading-reading)]">
            <Markdown content={linked} className="board-assistant__prose break-words" />
          </ClampedText>
        </div>
      </Card>
    </article>
  );
}
