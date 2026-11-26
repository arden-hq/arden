import {
  agentVerb,
  workflowStopReason,
  type SenderRowModel,
  SENDER_KIND
} from "@/domain/chat/senders";

export interface ReportSentenceModel {
  readonly name: string;
  readonly verb: string;
  readonly why: string | null;
}

export function reportSentenceText({ name, verb, why }: ReportSentenceModel): string {
  return why === null ? `${name} ${verb}` : `${name} ${verb}: ${why}`;
}

export function senderReportSentence(
  sender: SenderRowModel,
  name: string | null | undefined
): ReportSentenceModel {
  const why = workflowStopReason(sender);
  if (why !== null)
    return {
      name: name || sender.label,
      verb: why === "" ? "stopped before finishing" : "stopped",
      why: why === "" ? null : why
    };
  return {
    name: name || sender.label,
    verb:
      sender.kind === SENDER_KIND.automation && sender.outcome === null
        ? "started"
        : agentVerb(sender),
    why: null
  };
}
