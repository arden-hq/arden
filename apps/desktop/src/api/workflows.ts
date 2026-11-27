import { scriptRoutes, type ScriptDetail } from "@arden-hq/protocol/workflows";
import { apiJson } from "@/api/core";

export type { ScriptDetail } from "@arden-hq/protocol/workflows";

interface ScriptApiTarget {
  readonly workflowRef: string;
  readonly sessionId: string;
}

export function getScriptApi({ workflowRef, sessionId }: ScriptApiTarget): Promise<ScriptDetail> {
  return apiJson<ScriptDetail>(scriptRoutes.item({ workflowRef, sessionId }));
}
