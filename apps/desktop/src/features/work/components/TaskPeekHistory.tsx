import type { ReactNode } from "react";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { DatedEntries } from "@/components/layout/DatedEntries";
import { TaskHistorySection, TaskRule } from "@/components/layout/TaskPeekLayout";
import { Button } from "@/components/ui/Button";
import { Markdown } from "@/components/ui/Markdown";
import { useFold } from "@/components/ui/useFold";
import { linksBridge } from "@/lib/desktop/bridge";
import type { TaskHistoryRow } from "../lib/taskPeek";

export function TaskPeekHistory({
  rows,
  hasChatOrigin,
  onOpenChatOrigin
}: {
  readonly rows: readonly TaskHistoryRow[];
  readonly hasChatOrigin: boolean;
  readonly onOpenChatOrigin: () => void;
}): ReactNode {
  const earlier = useFold(rows);
  if (rows.length === 0) return null;
  const entries = earlier.shown.map((row) => {
    const source = row.source;
    let content: ReactNode;
    if (source?.kind === "chat" && hasChatOrigin) {
      content = (
        <span>
          {row.text}{" "}
          <Button textRole="inline" onClick={onOpenChatOrigin}>
            {source.label}
          </Button>
        </span>
      );
    } else if (source?.kind === "connection_item") {
      const url = source.url;
      content =
        url !== undefined ? (
          <span>
            {row.text}{" "}
            <Button textRole="inline" onClick={() => void linksBridge().openExternal(url)}>
              {source.label}
            </Button>
          </span>
        ) : (
          <span>
            {row.text} {source.label}
          </span>
        );
    } else {
      content = (
        <WikiLinks>
          <Markdown content={row.text} className="typeset-compact" />
        </WikiLinks>
      );
    }
    return {
      id: row.id,
      at: row.at,
      verb: row.verb,
      content
    };
  });
  return (
    <>
      <TaskRule />
      <TaskHistorySection label="History" meta={String(rows.length)}>
        <DatedEntries
          label="Task history"
          entries={entries}
          more={earlier.hidden > 0 ? { hidden: earlier.hidden, onShow: earlier.unfold } : undefined}
        />
      </TaskHistorySection>
    </>
  );
}
