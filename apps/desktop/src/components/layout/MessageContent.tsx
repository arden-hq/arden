import type { ReactNode } from "react";
import clsx from "clsx";
import "./message-content.css";

export function MessageContent({
  kind = "end",
  children
}: {
  readonly kind?: "end" | "brief";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="board-user__content" data-message-content={kind}>
      {children}
    </div>
  );
}

export function Bubble({
  kind,
  children
}: {
  readonly kind: BubbleKind;
  readonly children: ReactNode;
}): ReactNode {
  const compact =
    kind === BUBBLE_KIND.peekSteer ||
    kind === BUBBLE_KIND.peekBrief ||
    kind === BUBBLE_KIND.peekAnswer;
  return (
    <div
      data-column="card"
      data-message-bubble={kind}
      className={clsx(
        "layout-message-bubble",
        !compact && "surface-panel text-left break-words",
        kind === BUBBLE_KIND.assistant || kind === BUBBLE_KIND.peekAnswer
          ? "board-assistant__bubble"
          : "board-user__bubble",
        !compact && kind !== BUBBLE_KIND.assistant && "text-ink"
      )}
    >
      {children}
    </div>
  );
}

const BUBBLE_KIND = {
  user: "user",
  assistant: "assistant",
  taskRequest: "task-request",
  peekSteer: "peek-steer",
  peekBrief: "peek-brief",
  peekAnswer: "peek-answer"
} as const;
type BubbleKind = (typeof BUBBLE_KIND)[keyof typeof BUBBLE_KIND];

export function BubbleLabel({
  kind,
  children
}: {
  readonly kind: "task";
  readonly children: ReactNode;
}): ReactNode {
  return <div data-bubble-label={kind}>{children}</div>;
}
