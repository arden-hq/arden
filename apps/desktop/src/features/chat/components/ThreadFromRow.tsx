import { UI_ROLE } from "@/stores/message-types";
import { Reply } from "@/components/icons";
import { selectSettledSession, sessionById } from "@/stores/session-sets";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";

const openedDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

export function ThreadFromRow(): React.JSX.Element | null {
  const session = useStore((s) => selectSettledSession(s));
  const sourceName = useStore((s) => {
    const sourceId = session?.thread_source?.session_id;
    return sessionById(s.sessions, sourceId)?.name?.trim();
  });
  const carriesSource = useStore((s) => {
    const sourceId = session?.thread_source?.session_id;
    if (sourceId === undefined) return false;
    return s.order.some((id) => {
      const message = s.messages.get(id);
      return message?.role === UI_ROLE.user && message.forwardedFrom?.sessionId === sourceId;
    });
  });
  const source = session?.thread_source;
  if (!session || !source || carriesSource) return null;
  const name = sourceName || "its chat";
  return (
    <div className="chat-relation" role="note">
      <Reply size={ICON.XS} aria-hidden />
      <span>From</span>
      {source.session_ref === null ? (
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
