import { memo, useMemo, useState, useSyncExternalStore } from "react";
import { useReducedMotionConfig } from "motion/react";
import { splitMarkdownBubbles } from "@arden-hq/protocol/chat";
import { Bubble, MessageContent } from "@/components/layout/MessageContent";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { Markdown } from "@/components/ui/Markdown";
import { AnswerBlockHostContext } from "@/features/chat/answer-ui/blockHost";
import { Visualization } from "@/features/chat/components/Visualization";
import { splitVisualizationProse } from "@/features/chat/lib/visualizationReference";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useAfterFrames } from "@/lib/react/useFrames";

const PACE_FLOOR_CHARS_PER_FRAME = 24;
const PACE_CATCH_UP_SHARE = 1 / 4;
const noopSubscribe = (): (() => void) => () => {};

function paceStep(backlog: number): number {
  if (backlog <= 0) return 0;
  return Math.min(
    backlog,
    Math.max(PACE_FLOOR_CHARS_PER_FRAME, Math.ceil(backlog * PACE_CATCH_UP_SHARE))
  );
}

function usePacedText(content: string, active: boolean): string {
  const reduced = useReducedMotionConfig() ?? false;
  const presented = useSyncExternalStore(
    active ? subscribeWindowPresentation : noopSubscribe,
    isWindowPresented
  );
  const pacing = active && !reduced && presented;
  const [shown, setShown] = useState(content);
  const caught = !pacing || !content.startsWith(shown);
  if (caught && shown !== content) setShown(content);
  const behind = !caught && shown.length < content.length;
  useAfterFrames(
    () =>
      setShown((current) =>
        content.startsWith(current)
          ? content.slice(0, current.length + paceStep(content.length - current.length))
          : current
      ),
    behind ? 1 : null,
    { restartOn: [shown] }
  );
  return caught ? content : shown;
}

function ProseBlock({
  content,
  sessionId,
  streaming,
  wasStreaming,
  bubble = false
}: {
  readonly content: string;
  readonly sessionId: string | null;
  readonly streaming: boolean;
  readonly wasStreaming: boolean;
  readonly bubble?: boolean;
}) {
  const parts = useMemo(() => splitVisualizationProse(content), [content]);
  return (
    <div
      className="board-assistant__content"
      data-answer-host={bubble ? undefined : ""}
      data-column=""
    >
      {parts.map((part, index) => {
        if (part.kind === "markdown") {
          return (
            <Markdown
              key={`markdown:${index}`}
              content={part.content}
              streaming={streaming && index === parts.length - 1}
              live={wasStreaming}
              animateWords={!bubble}
              externalLinkFavicons
              column
              className="board-assistant__prose break-words"
            />
          );
        }
        if (sessionId === null) {
          return (
            <p
              key={`visualization:${part.reference.ref}`}
              className="text-fixed-label leading-[calc(1.25/0.875)] text-muted"
            >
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
  );
}

export const AssistantProse = memo(function AssistantProse({
  content,
  messageId,
  blockIndexOffset = 0,
  sessionId,
  streaming,
  beingFixed,
  splitBubbles = false,
  singleBubble = false,
  entryMotion = false
}: {
  readonly content: string;
  readonly messageId: string;
  readonly blockIndexOffset?: number;
  readonly sessionId: string | null;
  readonly streaming: boolean;
  readonly beingFixed: boolean;
  readonly splitBubbles?: boolean;
  readonly singleBubble?: boolean;
  readonly entryMotion?: boolean;
}) {
  const [wasStreaming, setWasStreaming] = useState(streaming);
  if (streaming && !wasStreaming) setWasStreaming(true);
  const paced = usePacedText(content, streaming && !splitBubbles);
  const bubbles = useMemo(
    () => (splitBubbles && !singleBubble ? splitMarkdownBubbles(paced) : [paced]),
    [splitBubbles, singleBubble, paced]
  );
  const [mountedBubbles] = useState(bubbles.length);
  const settled = streaming ? undefined : content;
  const host = useMemo(
    () =>
      sessionId === null
        ? null
        : { sessionId, messageId, blockIndexOffset, streaming, content: settled, beingFixed },
    [sessionId, messageId, blockIndexOffset, streaming, settled, beingFixed]
  );
  return (
    <AnswerBlockHostContext value={host}>
      <ImageGroup>
        {splitBubbles ? (
          <div data-answer-host="" className="w-full min-w-0">
            <MessageContent kind="assistant">
              {bubbles.map((block, index) => (
                <Bubble
                  key={`bubble:${index}`}
                  kind="assistant"
                  arrive={entryMotion && wasStreaming && index >= mountedBubbles}
                >
                  <ProseBlock
                    content={block}
                    sessionId={sessionId}
                    streaming={streaming && index === bubbles.length - 1}
                    wasStreaming={false}
                    bubble
                  />
                </Bubble>
              ))}
            </MessageContent>
          </div>
        ) : (
          <ProseBlock
            content={paced}
            sessionId={sessionId}
            streaming={streaming}
            wasStreaming={wasStreaming}
          />
        )}
      </ImageGroup>
    </AnswerBlockHostContext>
  );
});
