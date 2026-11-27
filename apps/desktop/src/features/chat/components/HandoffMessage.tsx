import { nameText } from "@arden-hq/protocol/sessions";
import { Card } from "@/components/layout/Layout";
import { useMemo } from "react";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import { Reply } from "@/components/icons";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { ClampedText } from "@/components/ui/ClampedText";
import { Markdown } from "@/components/ui/Markdown";
import { ICON } from "@/lib/theme/icons";
import { formatMessageTime } from "@/lib/format/format";
import { useStore } from "@/stores";
import { bareChatRefs, handoffSource, linkChatRefs } from "@/domain/chat/handoff";
import { entryAnimation, useMessage } from "@/features/chat/lib/messageShared";

const NO_NAMES: readonly string[] = [];

export function HandoffMessage({ id }: { id: string }): React.JSX.Element | null {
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
    for (let index = 0; index + 1 < named.length; index += 2) {
      const ref = named[index];
      const name = named[index + 1];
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
        <ClampedBrief content={linked} />
      </Card>
    </article>
  );
}

function ClampedBrief({ content }: { content: string }) {
  return (
    <div>
      <ClampedText lines={5} className="leading-[var(--leading-reading)]">
        <Markdown content={content} className="board-assistant__prose break-words" />
      </ClampedText>
    </div>
  );
}
