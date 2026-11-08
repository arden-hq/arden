import { useState } from "react";
import { workflowRunState } from "@/domain/activity/workflow-execution";
import { useCachedRead } from "@/hooks/useCachedRead";
import { openWorkflowReference } from "@/actions/workflows";
import { cancelWorkflow } from "@/actions/workflows";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { Spinner } from "@/components/ui/Spinner";
import { useMemo } from "react";
import type { ScriptCallItem } from "@/stores/types";
import { workflowRunFromItem, settledTrace } from "@/stores/workflow-trace";
import { useReconciledWorkflowTrace } from "@/hooks/useDurableWorkflow";
import { WorkResults } from "@/features/chat/components/WorkResults";

export function WorkflowWork({
  item,
  sessionId,
  messageId
}: {
  item: ScriptCallItem;
  sessionId: string | null;
  messageId?: string | undefined;
}) {
  const [failure, setFailure] = useState<string>();
  const run = useMemo(() => workflowRunFromItem(item), [item]);
  const { read, retry } = useReconciledWorkflowTrace(run, sessionId);
  const detail = read.detail;
  const currentDetail =
    detail && run && detail.script.version >= run.version && read.kind === "ready"
      ? detail
      : undefined;
  const trace = currentDetail && run ? settledTrace(currentDetail, run) : undefined;
  const status = run ? workflowRunState(currentDetail?.script.status ?? run.status) : undefined;
  const controls = [
    status &&
      (status.label === "Running" ||
        status.label === "Queued" ||
        status.label === "Waiting for input") && (
        <p key="status" className="m-0 text-sm text-muted">
          {status.label}
        </p>
      ),
    failure && <InlineError key="command-failure">{failure}</InlineError>,
    run && read.kind === "loading" && <Spinner key="loading" label="Loading result" />,
    read.kind === "error" && (
      <InlineError key="read-failure" onRetry={retry}>
        Couldn’t load the result.
      </InlineError>
    ),
    run &&
      sessionId &&
      (status?.label === "Running" ||
        status?.label === "Queued" ||
        status?.label === "Waiting for input") && (
        <Button
          key="stop"
          variant="quiet"
          onClick={() =>
            void cancelWorkflow({ sessionId, workflowRef: run.workflowRef }).catch(() =>
              setFailure("Could not stop this work. Try again.")
            )
          }
        >
          Stop
        </Button>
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
}) {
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
