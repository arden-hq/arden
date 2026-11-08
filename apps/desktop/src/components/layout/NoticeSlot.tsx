import type { ReactElement, ReactNode } from "react";
import "./notice-slot.css";

export function NoticeSlot({
  kind,
  children
}: {
  kind:
    | "terminal"
    | "terminal-fill"
    | "memory-review"
    | "memory-editor"
    | "action-start"
    | "permission-list";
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
