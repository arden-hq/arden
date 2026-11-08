import { Children, type ReactNode } from "react";
import { DoneActionCards } from "@/components/domain/DoneActionCards";
import { InlineError } from "@/components/ui/InlineError";
import { doneActionOf } from "@/domain/approval/doneAction";
import type { ActivityItem } from "@/stores";
import { FileEditResult } from "@/features/chat/components/FileEditResult";

export function WorkResults({
  items,
  children,
  messageId
}: {
  items: readonly ActivityItem[];
  children?: ReactNode;
  messageId?: string | undefined;
}) {
  const done = items.flatMap((item) => doneActionOf(item) ?? []);
  const parts = Children.toArray([
    children,
    items.some(resultMissing) && (
      <InlineError key="failure">Some steps didn't finish. Completed results are kept.</InlineError>
    ),
    ...items.map((item) =>
      item.appliedFileEdit ? (
        <FileEditResult key={`edit:${item.id}`} change={item.appliedFileEdit} />
      ) : null
    )
  ]);
  const outcome =
    parts.length === 0 ? null : (
      <div className="board-work-outcome" data-id={messageId}>
        {parts}
      </div>
    );
  if (done.length === 0) return outcome;
  return (
    <>
      {outcome}
      <DoneActionCards actions={done} />
    </>
  );
}

function resultMissing(item: ActivityItem): boolean {
  return (item.error === true && item.result == null) || item.outcome?.status === "uncertain";
}
