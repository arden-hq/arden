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
  readonly kind: "user" | "assistant" | "task-request" | "peek-steer" | "peek-brief";
  readonly children: ReactNode;
}): ReactNode {
  const compact = kind === "peek-steer" || kind === "peek-brief";
  return (
    <div
      data-column="card"
      data-message-bubble={kind}
      className={clsx(
        "layout-message-bubble",
        !compact && "surface-panel text-left break-words",
        kind === "assistant" ? "board-assistant__bubble" : "board-user__bubble",
        !compact && kind !== "assistant" && "text-ink"
      )}
    >
      {children}
    </div>
  );
}

export function BubbleLabel({
  kind,
  children
}: {
  readonly kind: "recipe" | "task";
  readonly children: ReactNode;
}): ReactNode {
  return <div data-bubble-label={kind}>{children}</div>;
}
