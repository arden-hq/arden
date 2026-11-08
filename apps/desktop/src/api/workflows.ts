import {
  scriptDecoders,
  scriptRoutes,
  type ScriptDetail,
  type ScriptSummary
} from "@arden-hq/protocol/workflows";
import { apiDecoded } from "@/api/core";

export type { ScriptDetail, ScriptSummary } from "@arden-hq/protocol/workflows";

interface ScriptApiTarget {
  readonly workflowRef: string;
  readonly sessionId: string;
}

export function getScriptApi({ workflowRef, sessionId }: ScriptApiTarget): Promise<ScriptDetail> {
  return apiDecoded(scriptRoutes.item({ workflowRef, sessionId }), scriptDecoders.detail);
}

export function cancelScriptApi({
  workflowRef,
  sessionId
}: ScriptApiTarget): Promise<ScriptSummary> {
  return apiDecoded(scriptRoutes.cancel({ workflowRef, sessionId }), scriptDecoders.summary, {
    method: "POST"
  });
}
