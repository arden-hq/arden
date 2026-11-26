import { useCachedRead } from "@/hooks/useCachedRead";
import { openWorkflowReference } from "@/actions/workflows";
import { InlineError } from "@/components/ui/InlineError";
import { Spinner } from "@/components/ui/Spinner";
import { useMemo } from "react";
import type { ScriptCallItem } from "@/stores/activity-types";
import { workflowRunFromItem, settledTrace } from "@/stores/workflow-trace";
import { useReconciledWorkflowTrace } from "@/hooks/useDurableWorkflow";
import { WorkResults } from "@/features/chat/components/WorkResults";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function WorkflowWork({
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
  const read = useCachedRead(JSON.stringify([sessionId, workflowRef]), () =>
    openWorkflowReference({ workflowRef, sessionId })
  );
  return (
    <>
      <WorkResults items={[]}>
        {[
          read.error && (
            <InlineError key="failure" onRetry={() => void read.refresh()}>
              Couldn’t load the result.
            </InlineError>
          ),
          read.loading && <Spinner key="loading" label="Loading result" />
        ]}
      </WorkResults>
      {read.value && <WorkflowWork item={read.value} sessionId={sessionId} />}
    </>
  );
}
