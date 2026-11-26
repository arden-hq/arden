import type { ScriptCallItem } from "@/stores/activity-types";
import { activityItemOf } from "@/stores/activity-item";
import { useStore } from "@/stores";
import { settledTrace, workflowRunsFromMessages } from "@/stores/workflow-trace";
import { moduleState } from "@/lib/data/moduleState";
import { getScriptApi, type ScriptDetail } from "@/api/workflows";

interface ScriptTarget {
  readonly workflowRef: string;
  readonly sessionId: string;
}

const workflowReads = moduleState(() => new Map<string, Promise<ScriptDetail>>());

export function fetchWorkflow(target: ScriptTarget): Promise<ScriptDetail> {
  const reads = workflowReads();
  const key = JSON.stringify([target.sessionId, target.workflowRef]);
  const pending = reads.get(key);
  if (pending) return pending;
  const request = getScriptApi(target).finally(() => reads.delete(key));
  reads.set(key, request);
  return request;
}

export function reconcileWorkflowDetail({
  sessionId,
  itemId,
  detail
}: {
  sessionId: string;
  itemId: string;
  detail: ScriptDetail;
}): void {
  const state = useStore.getState();
  if (state.currentSessionId !== sessionId) return;
  const run = workflowRunsFromMessages(state.messages).find((entry) => entry.itemId === itemId);
  if (!run) return;
  const codeModeTrace = settledTrace(detail, run);
  if (codeModeTrace) state.patchLocalActivityItem(itemId, { codeModeTrace });
}

export async function openWorkflowReference({
  workflowRef,
  sessionId
}: {
  workflowRef: string;
  sessionId: string;
}): Promise<ScriptCallItem> {
  const detail = await fetchWorkflow({ workflowRef, sessionId });
  const trace = {
    phases: [],
    tools: [],
    agents: [],
    detached: {
      workflowRef,
      version: detail.script.version,
      attempt: detail.script.attempt,
      status: detail.script.status
    }
  };
  return activityItemOf({
    id: `workflow:${workflowRef}`,
    // oxlint-disable-next-line arden/source-contracts -- a Workflow opened from its card reads as the script call that started it
    kind: "code_mode",
    semanticKind: "code",
    target: "",
    toolCallId: detail.script.origin_tool_call_id,
    runId: detail.script.origin_run_id,
    displayTitle: "Workflow",
    status: "executed",
    codeModeTrace: trace
  });
}
