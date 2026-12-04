import { memo, useMemo, useState, useSyncExternalStore } from "react";
import { useReducedMotionConfig } from "motion/react";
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
  const [wasStreaming, setWasStreaming] = useState(streaming);
  if (streaming && !wasStreaming) setWasStreaming(true);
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
            if (part.kind === "markdown") {
              return (
                <Markdown
                  key={`markdown:${index}`}
                  content={part.content}
                  streaming={streaming && index === parts.length - 1}
                  live={wasStreaming}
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
      </ImageGroup>
    </AnswerBlockHostContext>
  );
});
