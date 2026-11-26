import { useDenseArray } from "@/lib/react/useDenseArray";
import { useMemo } from "react";
import { useStore } from "@/stores";
import {
  isLiveWorkflowRun,
  workflowRunsFromMessages,
  type PeekWorkflowRun
} from "@/stores/workflow-trace";
import { useReconciledWorkflowTrace } from "@/hooks/useDurableWorkflow";

export function WorkflowReconcilers(): React.JSX.Element[] | null {
  const sessionId = useStore((s) => s.currentSessionId);
  const workflowRuns = useStore(useDenseArray((s) => workflowRunsFromMessages(s.messages)));
  const liveRuns = useMemo(() => workflowRuns.filter(isLiveWorkflowRun), [workflowRuns]);
  if (sessionId === null) return null;
  return liveRuns.map((run) => (
    <WorkflowRunReconciler key={run.workflowRef} run={run} sessionId={sessionId} />
  ));
}

function WorkflowRunReconciler({ run, sessionId }: { run: PeekWorkflowRun; sessionId: string }) {
  useReconciledWorkflowTrace(run, sessionId, { pollIntervalMs: 30_000 });
  return null;
}
