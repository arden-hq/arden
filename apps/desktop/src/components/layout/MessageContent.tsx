import type { ReactNode } from "react";
import clsx from "clsx";
import "./message-content.css";

const USER_CONTENT_CLASS = String.raw`board-user__content flex flex-col w-full max-w-full [&>*+*]:mt-[var(--chat-group-gap)] [&>*]:max-w-full [&>.board-user\_\_files]:flex [&>.board-user\_\_files]:flex-wrap [&>.board-user\_\_files]:justify-end [&>.board-user\_\_files]:gap-1.5`;
const ASSISTANT_CONTENT_CLASS =
  "flex flex-col items-start w-full max-w-full [&>*+*]:mt-[var(--chat-group-gap)] [&>*]:max-w-full";

const contentClassOf = (kind: "end" | "brief" | "assistant"): string => {
  if (kind === "assistant") return ASSISTANT_CONTENT_CLASS;
  return clsx(USER_CONTENT_CLASS, kind === "brief" ? "items-start" : "items-end");
};

export function MessageContent({
  kind = "end",
  children
}: {
  readonly kind?: "end" | "brief" | "assistant";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className={contentClassOf(kind)} data-message-content={kind}>
      {children}
    </div>
  );
}

export function Bubble({
  kind,
  arrive = false,
  children
}: {
  readonly kind: BubbleKind;
  readonly arrive?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const compact = kind === "peek-steer" || kind === "peek-brief";
  const isUserSide = kind !== "assistant";
  let sideClass: string | undefined;
  if (kind === "peek-brief") {
    sideClass =
      "rounded-shell bg-transparent shadow-none [&_.typeset]:[--typeset-ink:var(--muted)] [&_.typeset]:text-muted";
  } else if (isUserSide) {
    sideClass = compact ? "board-user__bubble" : "board-user__bubble max-w-[var(--bubble-measure)]";
  } else {
    sideClass = "board-assistant__bubble";
  }
  return (
    <div
      data-column="card"
      data-message-bubble={kind}
      data-arrive={arrive ? "" : undefined}
      className={clsx(
        "px-0 text-pretty [&>[data-bubble-label=task]+*]:mt-1",
        compact
          ? "relative py-1.5 max-w-full text-label leading-[var(--leading-body)] [overflow-wrap:anywhere]"
          : "py-[var(--bubble-pad-block)] surface-panel text-left break-words",
        sideClass,
        !compact && kind !== "assistant" && "text-ink"
      )}
    >
      {children}
    </div>
  );
}

type BubbleKind = "user" | "assistant" | "task-request" | "peek-steer" | "peek-brief";

export function BubbleLabel({
  kind,
  children
}: {
  readonly kind: "task";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-bubble-label={kind}
      className="flex items-center gap-1.5 text-muted text-metadata font-medium"
    >
      {children}
    </div>
  );
}
