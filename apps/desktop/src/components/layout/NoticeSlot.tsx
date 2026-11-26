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
        kind === NOTICE_SLOT_KIND.terminalFill
          ? "notice-slot chat-terminal__placeholder"
          : "notice-slot"
      }
      data-notice-slot={kind}
    >
      {children}
    </div>
  );
}

const NOTICE_SLOT_KIND = {
  terminal: "terminal",
  terminalFill: "terminal-fill",
  activity: "activity",
  memoryReview: "memory-review",
  memoryEditor: "memory-editor",
  permissionList: "permission-list"
} as const;
type NoticeSlotKind = (typeof NOTICE_SLOT_KIND)[keyof typeof NOTICE_SLOT_KIND];
