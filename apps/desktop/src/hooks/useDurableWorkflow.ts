import { useEffect, useState } from "react";
import {
  isLiveWorkflowStatus,
  type ScriptDetail,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import { fetchWorkflow, reconcileWorkflowDetail } from "@/actions/workflows";
import type { PeekWorkflowRun } from "@/stores/workflow-trace";

interface ObservedWorkflow {
  readonly itemId: string;
  readonly workflowRef: string;
  readonly sessionId: string;
  readonly version: number;
  readonly status: WorkflowStatus;
}

export type WorkflowRead =
  | { readonly kind: "loading"; readonly detail: ScriptDetail | undefined }
  | { readonly kind: "error"; readonly detail: ScriptDetail | undefined }
  | { readonly kind: "ready"; readonly detail: ScriptDetail };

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

  useEffect(() => {
    if (itemId === undefined || workflowRef === undefined || sessionId === undefined) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = async (): Promise<void> => {
      try {
        const next = await fetchWorkflow({ workflowRef, sessionId });
        if (!active) return;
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
        if (isLiveWorkflowStatus(next.script.status))
          timer = setTimeout(() => void reconcile(), interval);
      } catch {
        if (!active) return;
        setState((current) => ({
          key,
          read: {
            kind: "error",
            detail: current?.key === key ? current.read.detail : undefined
          }
        }));
        if (observedStatus !== undefined && isLiveWorkflowStatus(observedStatus))
          timer = setTimeout(() => void reconcile(), interval);
      }
    };
    void reconcile();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [itemId, workflowRef, sessionId, observedVersion, observedStatus, interval, key, retryCount]);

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
