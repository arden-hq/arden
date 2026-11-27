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
  const compact = kind === "peek-steer" || kind === "peek-brief" || kind === "peek-answer";
  return (
    <div
      data-column="card"
      data-message-bubble={kind}
      className={clsx(
        "layout-message-bubble",
        !compact && "surface-panel text-left break-words",
        kind === "assistant" || kind === "peek-answer"
          ? "board-assistant__bubble"
          : "board-user__bubble",
        !compact && kind !== "assistant" && "text-ink"
      )}
    >
      {children}
    </div>
  );
}

type BubbleKind =
  | "user"
  | "assistant"
  | "task-request"
  | "peek-steer"
  | "peek-brief"
  | "peek-answer";

export function BubbleLabel({
  kind,
  children
}: {
  readonly kind: "task";
  readonly children: ReactNode;
}): ReactNode {
  return <div data-bubble-label={kind}>{children}</div>;
}
