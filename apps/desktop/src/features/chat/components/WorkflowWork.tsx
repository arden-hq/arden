import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { openWorkflowReference } from "@/actions/workflows";
import { InlineError } from "@/components/ui/InlineError";
import { Spinner } from "@/components/ui/Spinner";
import { isCodeMode } from "@/domain/activity/agent";
import { WorkResults } from "@/features/chat/components/WorkResults";
import { useReconciledWorkflowTrace } from "@/hooks/useDurableWorkflow";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { queryClient } from "@/lib/data/queryClient";
import type { ActivityItem } from "@/stores";
import { ACTIVITY_ITEM_PRESENTATION, type ScriptCallItem } from "@/stores/activity-types";
import { workflowRunFromItem, settledTrace } from "@/stores/workflow-trace";

export function WorkEvidence({
  items,
  sessionId,
  messageId
}: {
  items: readonly ActivityItem[];
  sessionId: string | null;
  messageId?: string | undefined;
}): React.JSX.Element {
  const visibleItems = items.filter(
    (item) => item.presentation !== ACTIVITY_ITEM_PRESENTATION.status
  );
  return (
    <>
      {visibleItems.filter(isCodeMode).map((item) => (
        <WorkflowWork key={item.id} item={item} sessionId={sessionId} messageId={messageId} />
      ))}
      <WorkResults items={visibleItems.filter((item) => !isCodeMode(item))} messageId={messageId} />
    </>
  );
}

function WorkflowWork({
  item,
  sessionId,
  messageId
}: {
  item: ScriptCallItem;
  sessionId: string | null;
  messageId?: string | undefined;
}): React.JSX.Element {
  const run = useMemo(() => workflowRunFromItem(item), [item]);
  const { read, retry } = useReconciledWorkflowTrace(run, sessionId);
  const detail = read.detail;
  const currentDetail =
    detail && run && detail.script.version >= run.version && read.kind === LOAD_PHASE.ready
      ? detail
      : undefined;
  const trace = currentDetail && run ? settledTrace(currentDetail, run) : undefined;
  const controls = [
    run && read.kind === LOAD_PHASE.loading && <Spinner key="loading" label="Loading result" />,
    read.kind === LOAD_PHASE.error && (
      <InlineError key="read-failure" onRetry={retry}>
        Couldn’t load the result.
      </InlineError>
    )
  ];
  return (
    <WorkResults
      items={[currentDetail ? { ...item, codeModeTrace: trace ?? item.codeModeTrace } : item]}
      messageId={messageId}
    >
      {controls}
    </WorkResults>
  );
}

export function WorkflowDelivery({
  workflowRef,
  sessionId
}: {
  workflowRef: string;
  sessionId: string;
}): React.JSX.Element {
  const read = useQuery(
    {
      queryKey: ["workflow-delivery", sessionId, workflowRef],
      queryFn: () => openWorkflowReference({ workflowRef, sessionId })
    },
    queryClient
  );
  return (
    <>
      <WorkResults items={[]}>
        {[
          read.error && (
            <InlineError key="failure" onRetry={() => void read.refetch()}>
              Couldn’t load the result.
            </InlineError>
          ),
          read.isFetching && <Spinner key="loading" label="Loading result" />
        ]}
      </WorkResults>
      {read.data && <WorkflowWork item={read.data} sessionId={sessionId} />}
    </>
  );
}
