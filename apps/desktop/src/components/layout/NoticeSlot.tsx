import type { ReactElement, ReactNode } from "react";
import "./notice-slot.css";

export function NoticeSlot({
  kind,
  children
}: {
  kind: NoticeSlotKind;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={
        kind === "terminal-fill" ? "notice-slot chat-terminal__placeholder" : "notice-slot"
      }
      data-notice-slot={kind}
    >
      {children}
    </div>
  );
}

type NoticeSlotKind =
  | "terminal"
  | "terminal-fill"
  | "activity"
  | "memory-review"
  | "memory-editor"
  | "permission-list";
