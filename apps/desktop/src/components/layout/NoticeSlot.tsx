import type { ReactElement, ReactNode } from "react";

const NOTICE_SLOT_CLASS: Record<NoticeSlotKind, string> = {
  terminal: "shrink-0 py-1.5 px-4",
  "terminal-fill":
    "chat-terminal__placeholder flex-1 min-h-25 flex items-center justify-center text-center",
  activity: "mt-5",
  "memory-review": "pt-2 px-[var(--memory-review-inline)] pb-3",
  "memory-editor": "pt-4",
  "permission-list": "py-2 px-4"
};

export function NoticeSlot({
  kind,
  children
}: {
  kind: NoticeSlotKind;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={NOTICE_SLOT_CLASS[kind]} data-notice-slot={kind}>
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
