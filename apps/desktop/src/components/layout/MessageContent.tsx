import type { ReactNode } from "react";
import clsx from "clsx";

export function MessageContent({
  kind = "end",
  children
}: {
  readonly kind?: "end" | "brief";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={clsx(
        "board-user__content flex flex-col w-full max-w-full [&>*+*]:mt-[var(--chat-group-gap)] [&>*]:max-w-full [&>.board-user__files]:flex [&>.board-user__files]:flex-wrap [&>.board-user__files]:justify-end [&>.board-user__files]:gap-1.5",
        kind === "brief" ? "items-start" : "items-end"
      )}
      data-message-content={kind}
    >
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
  const isUserSide = !(kind === "assistant" || kind === "peek-answer");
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
      className={clsx(
        "px-0 text-pretty [&>[data-bubble-label=task]+*]:mt-1",
        compact
          ? "relative py-1.5 max-w-full text-sm leading-[var(--leading-body)] [overflow-wrap:anywhere]"
          : "py-2 surface-panel text-left break-words",
        sideClass,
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
  return (
    <div
      data-bubble-label={kind}
      className="flex items-center gap-1.5 text-muted text-xs font-medium"
    >
      {children}
    </div>
  );
}
