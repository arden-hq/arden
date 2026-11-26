import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import { SESSION_LIVE_PART_KIND } from "@/session-sync/documentTypes";
import type { projectSessionDocumentUi } from "@/session-sync/uiProjection";

export function snapshotCompacting(
  selection: ReturnType<typeof projectSessionDocumentUi>["selection"],
  activeRunId: string | null
): boolean {
  if (activeRunId === null) return false;
  const lifecycle = selection.semanticEvents.findLast(
    (event) =>
      (event.type === SERVER_EVENT_TYPE.compactionStarted ||
        event.type === SERVER_EVENT_TYPE.compactionFinished) &&
      event.run_id === activeRunId
  );
  if (lifecycle?.type !== SERVER_EVENT_TYPE.compactionStarted) return false;
  const startedAt = lifecycle.seq ?? 0;
  const laterSemanticProof = selection.semanticEvents.some((event) => {
    if ((event.seq ?? 0) <= startedAt) return false;
    return (
      (isRunTerminalEvent(event) || event.type === SERVER_EVENT_TYPE.thinking) &&
      event.run_id === activeRunId
    );
  });
  if (laterSemanticProof) return false;
  return !selection.liveParts.some((part) => {
    if (
      part.kind === SESSION_LIVE_PART_KIND.text ||
      part.kind === SESSION_LIVE_PART_KIND.reasoning
    ) {
      return part.lastSequence > startedAt;
    }
    return (part.startEvent?.seq ?? 0) > startedAt;
  });
}
