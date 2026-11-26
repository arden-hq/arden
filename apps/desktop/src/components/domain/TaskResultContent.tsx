import { RESULT_SUMMARY_STATE } from "@/lib/protocolValues/states";
import { useState, type ReactNode } from "react";
import type { SpaceTaskResult } from "@arden-hq/protocol/spaces/work";
import { Disclosure } from "@/components/ui/Disclosure";
import { Markdown } from "@/components/ui/Markdown";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { useTaskResultRead, type TaskResultSurface } from "@/hooks/useTaskResultRead";
import { InlineError } from "@/components/ui/InlineError";
import { SPACE_TASK_RESULT_KIND } from "@/lib/protocolValues/spaces";

function taskResultSummary(result: SpaceTaskResult): string | null {
  return (
    (result.summary.kind === RESULT_SUMMARY_STATE.summary ? result.summary.text : null) ??
    (result.source.kind === SPACE_TASK_RESULT_KIND.attempt ? result.text : null)
  );
}

function TaskResultSummary({ result }: { result: SpaceTaskResult }) {
  const summary = taskResultSummary(result);
  return summary ? (
    <WikiLinks>
      <Markdown content={summary} className="typeset-compact" />
    </WikiLinks>
  ) : null;
}

export function TaskResultContent({
  result,
  surface,
  foot
}: {
  result: SpaceTaskResult;
  surface: TaskResultSurface;
  foot?: ReactNode;
}): React.JSX.Element {
  const [expandedKey, setExpandedKey] = useState<string>();
  const expanded = expandedKey === result.result_key;
  const summary = taskResultSummary(result) ?? undefined;
  const {
    ref: resultReadRef,
    failed: readFailed,
    retry: retryRead
  } = useTaskResultRead({ result: summary || expanded ? result : undefined, surface });
  const hasDetail = result.text !== summary;
  return (
    <div className="task-result-content">
      {summary && (
        <div ref={resultReadRef}>
          <TaskResultSummary result={result} />
        </div>
      )}
      {(hasDetail || foot) && (
        <div className="task-result-content__admin">
          {hasDetail && (
            <div className="task-result-content__details">
              <Disclosure
                label="Details"
                lazy
                open={expanded}
                onOpenChange={(open) => setExpandedKey(open ? result.result_key : undefined)}
              >
                <div ref={summary ? undefined : resultReadRef}>
                  <WikiLinks>
                    <Markdown content={result.text} className="typeset-compact" />
                  </WikiLinks>
                </div>
              </Disclosure>
            </div>
          )}
          {foot}
        </div>
      )}
      {readFailed && (
        <InlineError onRetry={retryRead}>Couldn’t mark this result as read.</InlineError>
      )}
    </div>
  );
}
