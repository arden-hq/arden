import { apiDecoded } from "@/api/core";
import { serviceBridge } from "@/lib/desktop/bridge";
import {
  processDecoders,
  processRequests,
  processRoutes,
  type ProcessSnapshot,
  type ProcessOutput
} from "@arden-hq/protocol/processes";

export function readProcesses(): Promise<ProcessSnapshot> {
  const native = serviceBridge()?.processes;
  if (native) return native().then(processDecoders.snapshot);
  return apiDecoded(processRoutes.snapshot, processDecoders.snapshot);
}
export function readProcessOutput(key: string): Promise<ProcessOutput> {
  return apiDecoded(processRoutes.output(key), processDecoders.output);
}
export async function stopProcess(key: string): Promise<void> {
  await apiDecoded(processRoutes.stop, processDecoders.action, {
    method: "POST",
    body: processRequests.stop({ key })
  });
}
