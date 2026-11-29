import { useState } from "react";
import { usePollLoop } from "@/lib/react/usePollLoop";
import {
  isLiveWorkflowStatus,
  type ScriptDetail,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import { fetchWorkflow, reconcileWorkflowDetail } from "@/actions/workflows";
import type { PeekWorkflowRun } from "@/stores/workflow-trace";
import { LOAD_PHASE } from "@/lib/data/loadView";

interface ObservedWorkflow {
  readonly itemId: string;
  readonly workflowRef: string;
  readonly sessionId: string;
  readonly version: number;
  readonly status: WorkflowStatus;
}

export type WorkflowRead =
  | { readonly kind: typeof LOAD_PHASE.loading; readonly detail: ScriptDetail | undefined }
  | { readonly kind: typeof LOAD_PHASE.error; readonly detail: ScriptDetail | undefined }
  | { readonly kind: typeof LOAD_PHASE.ready; readonly detail: ScriptDetail };

interface WorkflowReadState {
  readonly key: string;
  readonly read: WorkflowRead;
}

function useDurableWorkflow(
  observed: ObservedWorkflow | undefined,
  { pollIntervalMs = 2_000 }: { pollIntervalMs?: number } = {}
): { read: WorkflowRead; retry: () => void } {
  const [state, setState] = useState<WorkflowReadState>();
  const [retryCount, setRetryCount] = useState(0);
  const itemId = observed?.itemId;
  const workflowRef = observed?.workflowRef;
  const sessionId = observed?.sessionId;
  const observedVersion = observed?.version;
  const observedStatus = observed?.status;
  const interval = Number.isFinite(pollIntervalMs) ? Math.max(1, pollIntervalMs) : 2_000;
  const key = JSON.stringify([sessionId, itemId, workflowRef]);

  usePollLoop(
    (signal) => async () => {
      if (itemId === undefined || workflowRef === undefined || sessionId === undefined) return null;
      const next = await fetchWorkflow({ workflowRef, sessionId }).catch(() => null);
      if (signal.aborted) return null;
      if (next === null) {
        setState((current) => ({
          key,
          read: {
            kind: "error",
            detail: current?.key === key ? current.read.detail : undefined
          }
        }));
        return observedStatus !== undefined && isLiveWorkflowStatus(observedStatus)
          ? interval
          : null;
      }
      reconcileWorkflowDetail({ sessionId, itemId, detail: next });
      setState((current) => {
        const previous = current?.key === key ? current.read.detail : undefined;
        return {
          key,
          read: {
            kind: "ready",
            detail: previous && previous.script.version > next.script.version ? previous : next
          }
        };
      });
      return isLiveWorkflowStatus(next.script.status) ? interval : null;
    },
    {
      enabled: itemId !== undefined && workflowRef !== undefined && sessionId !== undefined,
      restartOn: [
        itemId,
        workflowRef,
        sessionId,
        observedVersion,
        observedStatus,
        interval,
        key,
        retryCount
      ]
    }
  );

  return {
    read: state?.key === key ? state.read : { kind: "loading", detail: undefined },
    retry: () => {
      setState((current) => ({
        key,
        read: { kind: "loading", detail: current?.key === key ? current.read.detail : undefined }
      }));
      setRetryCount((count) => count + 1);
    }
  };
}

export function useReconciledWorkflowTrace(
  run: PeekWorkflowRun | undefined,
  sessionId: string | null,
  options: { pollIntervalMs?: number } = {}
): { read: WorkflowRead; retry: () => void } {
  return useDurableWorkflow(
    run === undefined || sessionId === null
      ? undefined
      : {
          itemId: run.itemId,
          workflowRef: run.workflowRef,
          sessionId,
          version: run.version,
          status: run.status
        },
    options
  );
}
