import { scriptRoutes, workflowDecoders, type ScriptDetail } from "@arden-hq/protocol/workflows";
import { apiDecoded } from "@/api/core";

export type { ScriptDetail } from "@arden-hq/protocol/workflows";

interface ScriptApiTarget {
  readonly workflowRef: string;
  readonly sessionId: string;
}

export function getScriptApi({ workflowRef, sessionId }: ScriptApiTarget): Promise<ScriptDetail> {
  return apiDecoded(scriptRoutes.item({ workflowRef, sessionId }), workflowDecoders.script);
}
