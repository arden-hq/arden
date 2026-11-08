import { memo, useMemo, useState } from "react";
import { Brain01 } from "@/components/icons";
import clsx from "clsx";
import { useStore } from "@/stores";
import { Markdown } from "@/components/ui/Markdown";
import { Disclosure } from "@/components/ui/Disclosure";
import { ThinkingStep } from "@/components/ui/ThinkingStep";
import { ICON } from "@/lib/theme/icons";
import { parseReasoningSteps } from "@/domain/chat/reasoningSteps";
import { formatDuration } from "@arden-hq/std/time";
import {
  SOURCE_FOCUS_CLASS,
  entryAnimation,
  useIsLast,
  useMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

export const ReasoningMessage = memo(function ReasoningMessage({ id }: { id: string }) {
  const message = useMessage(id);
  const isLast = useIsLast(id);
  const running = useStore((s) => s.running);
  const sourceFocused = useSourceFocused(id);
  const [openStep, setOpenStep] = useState<number | null>(null);
  const [readerChose, setReaderChose] = useState(false);
  const isStreaming = isLast && running;
  const steps = useMemo(() => parseReasoningSteps(message?.content ?? ""), [message?.content]);
  const liveStep = isStreaming ? steps.length - 1 : null;

  const [streamStartedAt, setStreamStartedAt] = useState<number | null>(null);
  const [thoughtMs, setThoughtMs] = useState<number | null>(null);
  if (isStreaming && streamStartedAt === null) setStreamStartedAt(Date.now());
  if (!isStreaming && streamStartedAt !== null) {
    setThoughtMs(Date.now() - streamStartedAt);
    setStreamStartedAt(null);
  }
  const thought =
    thoughtMs !== null && thoughtMs >= 1_000 ? `Thought for ${formatDuration(thoughtMs)}` : null;

  if (!message || steps.length === 0) return null;

  return (
    <article
      className={clsx(
        "board-reasoning grid grid-cols-[minmax(0,1fr)] min-w-0 transition-[background-color,box-shadow] duration-panel",
        entryAnimation(message, "animate-roll-in"),
        sourceFocused && SOURCE_FOCUS_CLASS
      )}
      data-id={id}
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      {steps.map((step, stepIndex) => {
        const tail = stepIndex === steps.length - 1;
        const active = isStreaming && tail;
        const live = stepIndex === liveStep;
        const open = readerChose ? openStep === stepIndex : live;
        const body = step.body && (
          <Markdown content={step.body} className="board-reasoning__step-body break-words" />
        );
        return (
          <ThinkingStep
            key={stepIndex}
            node={<Brain01 size={ICON.SM} />}
            last={tail}
            className="board-trace-row transition-colors hover:bg-fill-hover"
          >
            <Disclosure
              skin="trail"
              disabled={!step.body}
              open={open}
              onOpenChange={(next) => {
                setReaderChose(true);
                setOpenStep(next ? stepIndex : null);
              }}
              label={
                <span className="board-reasoning__step-label">
                  <BlurSwap swapKey={step.label ?? "Reasoning"} className="max-w-full">
                    <span
                      className={clsx(
                        "truncate",
                        active && "dp-running-text dp-running-text--cadenced"
                      )}
                    >
                      {step.label ?? "Reasoning"}
                    </span>
                  </BlurSwap>
                </span>
              }
              meta={tail && thought ? thought : undefined}
            >
              {live ? <EdgeScroll className="board-reasoning__stream">{body}</EdgeScroll> : body}
            </Disclosure>
          </ThinkingStep>
        );
      })}
    </article>
  );
});
