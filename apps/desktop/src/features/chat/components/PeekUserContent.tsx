import { useMemo } from "react";
import { splitAttachedFiles } from "@arden-hq/protocol/chat";
import { ClampedText } from "@/components/ui/ClampedText";
import { Markdown } from "@/components/ui/Markdown";
import { SentFileChip } from "@/features/chat/components/AttachedFileChip";
import { Bubble, MessageContent } from "@/components/layout/MessageContent";

export function PeekUserContent({
  content,
  kind = "steer"
}: {
  readonly content: string;
  readonly kind?: PeekUserContentKind;
}): React.JSX.Element {
  const sent = useMemo(() => splitAttachedFiles(content), [content]);
  return (
    <MessageContent kind={kind === PEEK_USER_CONTENT_KIND.brief ? "brief" : "end"}>
      {sent.files.length > 0 && (
        <div className="board-user__files">
          {sent.files.map((file) => (
            <SentFileChip
              key={file.path}
              name={file.name}
              path={file.path}
              directory={file.directory}
            />
          ))}
        </div>
      )}
      {sent.text.trim().length > 0 && <ClampedBubble content={sent.text} kind={kind} />}
    </MessageContent>
  );
}

const PEEK_USER_CONTENT_KIND = { steer: "steer", brief: "brief" } as const;
type PeekUserContentKind = (typeof PEEK_USER_CONTENT_KIND)[keyof typeof PEEK_USER_CONTENT_KIND];

function ClampedBubble({ content, kind }: { content: string; kind: ClampedBubbleKind }) {
  return (
    <Bubble kind={kind === PEEK_USER_CONTENT_KIND.brief ? "peek-brief" : "peek-steer"}>
      <ClampedText lines={15}>
        <Markdown content={content} className="typeset-verbatim break-words" />
      </ClampedText>
    </Bubble>
  );
}

type ClampedBubbleKind = (typeof PEEK_USER_CONTENT_KIND)[keyof typeof PEEK_USER_CONTENT_KIND];
