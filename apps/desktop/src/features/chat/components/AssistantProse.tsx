import { usePacedText } from "@/features/chat/hooks/usePacedText";
import { memo, useMemo } from "react";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { Markdown } from "@/components/ui/Markdown";
import { AnswerBlockHostContext } from "@/features/chat/answer-ui/blockHost";
import { Visualization } from "@/features/chat/components/Visualization";
import {
  splitVisualizationProse,
  VISUALIZATION_PROSE_PART_KIND
} from "@/features/chat/lib/visualizationReference";

export const AssistantProse = memo(function AssistantProse({
  content,
  messageId,
  sessionId,
  streaming,
  beingFixed
}: {
  readonly content: string;
  readonly messageId: string;
  readonly sessionId: string | null;
  readonly streaming: boolean;
  readonly beingFixed: boolean;
}) {
  const paced = usePacedText(content, streaming);
  const parts = useMemo(() => splitVisualizationProse(paced), [paced]);
  const settled = streaming ? undefined : content;
  const host = useMemo(
    () =>
      sessionId === null ? null : { sessionId, messageId, streaming, content: settled, beingFixed },
    [sessionId, messageId, streaming, settled, beingFixed]
  );
  return (
    <AnswerBlockHostContext value={host}>
      <ImageGroup>
        <div className="board-assistant__content" data-answer-host="" data-column="">
          {parts.map((part, index) => {
            if (part.kind === VISUALIZATION_PROSE_PART_KIND.markdown) {
              return (
                <Markdown
                  key={`markdown:${index}`}
                  content={part.content}
                  streaming={streaming && index === parts.length - 1}
                  live
                  externalLinkFavicons
                  column
                  className="board-assistant__prose break-words"
                />
              );
            }
            if (sessionId === null) {
              return (
                <p key={`visualization:${part.reference.ref}`} className="text-sm text-muted">
                  {part.reference.summary || "Visualization unavailable"}
                </p>
              );
            }
            return (
              <Visualization
                key={`visualization:${part.reference.ref}`}
                sessionId={sessionId}
                reference={part.reference}
              />
            );
          })}
        </div>
      </ImageGroup>
    </AnswerBlockHostContext>
  );
});
