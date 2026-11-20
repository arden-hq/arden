import { handoffSource } from "@/domain/chat/handoff";
import {
  previewMarkup,
  type InteractionOutcome,
  type InteractionSender
} from "@arden-hq/protocol/chat";
import { isCommandArrival, isInternalWorkMessage, isSenderArrival } from "@arden-hq/protocol/views";
import { endKindOf, isQuietEnd } from "@arden-hq/protocol/runs";
import type { UiMessage } from "@/stores/types";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";

const CONTEXT_LABEL = {
  fresh: "Fresh context",
  continue: "Continuing conversation",
  fork: "A copy of the chat"
} as const;
type SenderKind = "agent" | "automation" | "workflow" | "command";

export interface SenderRowModel {
  readonly kind: SenderKind;
  readonly label: string;
  readonly name: string;
  readonly isReport: boolean;
  readonly isProgress: boolean;
  readonly preview: string;
  readonly body: string;
  readonly outcome: InteractionOutcome | null;
  readonly sessionId: string | null;
  readonly sessionRef: string | null;
  readonly taskId: string | null;
  readonly contextLabel: string | null;
  readonly workflowRef: string | null;
}

const LABEL: Record<SenderKind, string> = {
  agent: "Agent",
  automation: "Automation",
  workflow: "Workflow",
  command: "Command"
};

function arrivalKind(sender: InteractionSender): SenderKind {
  if (isCommandArrival(sender)) return "command";
  return sender.from.source === "workflow" ? "workflow" : "agent";
}

/** Whether a row the person did not write draws in the chat, by who sent it:
 *  an agent's message, report or assignment (the handoff), a Workflow's or a
 *  command's arrival. An automation's prompt draws as its own automation row;
 *  the harness's notices draw nothing. Payloads that draw on their own (a
 *  report, a handoff, a connection) are decided by the caller. */
export function senderDrawsRow(sender: InteractionSender): boolean {
  switch (sender.from.source) {
    case "agent":
      return true;
    case "workflow":
    case "tool":
      return sender.kind !== "assignment";
    case "automation":
    case "harness":
      return false;
  }
}

/** Work input kept for the main agent and never drawn as a row of its own. */
export function isInternalWork(message: UiMessage | undefined): boolean {
  if (message?.role !== "user" || message.sender === undefined) return false;
  return isInternalWorkMessage({
    role: "interaction",
    sender: message.sender,
    communication: message.communication,
    update: message.update,
    agentResult: message.agentResult,
    fromChat: message.fromChat,
    forwardedFrom: message.forwardedFrom
  });
}

export function agentVerb(
  sender: Pick<SenderRowModel, "isReport" | "isProgress" | "outcome">
): string {
  switch (sender.outcome) {
    case null:
    case "completed":
      if (sender.isReport) return "finished";
      return sender.isProgress ? "sent an update" : "messaged";
    case "failed":
      return "failed";
    case "cancelled":
      return "was stopped";
    case "needs_attention":
      return "stopped before finishing";
    case "interrupted":
      return "stopped at a restart";
  }
}

export function workflowStopReason(
  sender: Pick<SenderRowModel, "kind" | "outcome" | "preview">
): string | null {
  if (sender.kind !== "workflow" || sender.outcome !== "failed") return null;
  return inlineLabel(sender.preview);
}

export function senderTone(outcome: InteractionOutcome | null): "danger" | undefined {
  return outcome === null || isQuietEnd(endKindOf(outcome)) ? undefined : "danger";
}

function outcomeOf(sender: InteractionSender | undefined): InteractionOutcome | null {
  if (sender?.kind !== "completion") return null;
  return sender.outcome === "completed" ? null : sender.outcome;
}

function senderPreviewLine(text: string): string {
  return previewMarkup(text) ?? "";
}

export function senderRowModel(message: UiMessage | undefined): SenderRowModel | null {
  if (message?.role !== "user" && message?.role !== "automation") return null;
  if (
    message.role === "user" &&
    (message.forwardedFrom !== undefined ||
      handoffSource(message) !== null ||
      isInternalWork(message))
  )
    return null;
  const sender = message.sender;
  const outcome = outcomeOf(sender);

  if (message.role === "automation") {
    const automation = message.automation;
    return {
      kind: "automation",
      label: LABEL.automation,
      name: automation.name,
      isReport: false,
      isProgress: false,
      preview: senderPreviewLine(automation.prompt),
      body: automation.prompt,
      outcome,
      sessionId: null,
      sessionRef: null,
      taskId: automation.taskId,
      contextLabel: CONTEXT_LABEL[automation.contextMode],
      workflowRef: null
    };
  }

  if (sender === undefined || !isSenderArrival(sender)) return null;
  const kind = arrivalKind(sender);
  const body = message.content;
  return {
    kind,
    label: LABEL[kind],
    name: kind === "workflow" ? "" : sender.from.name?.trim() || sender.from.id,
    isReport: sender.kind === "completion",
    isProgress: sender.kind === "message" && sender.caused_by?.type === "run",
    preview: senderPreviewLine(sender.preview?.trim() || body),
    body,
    outcome,
    sessionId: null,
    sessionRef: kind === "agent" ? sender.from.id : null,
    taskId: null,
    contextLabel: null,
    workflowRef: kind === "workflow" ? sender.from.id : null
  };
}

export function isRoutineCompletion(message: UiMessage | undefined): boolean {
  if (
    message?.role !== "user" ||
    message.forwardedFrom !== undefined ||
    handoffSource(message) !== null ||
    isInternalWork(message)
  )
    return false;
  const sender = message.sender;
  return (
    isSenderArrival(sender) &&
    sender?.kind === "completion" &&
    senderTone(outcomeOf(sender)) === undefined
  );
}

export function hasSenderRow(message: UiMessage | undefined): boolean {
  if (message?.role === "automation") return true;
  if (
    message?.role !== "user" ||
    message.forwardedFrom !== undefined ||
    handoffSource(message) !== null ||
    isInternalWork(message)
  )
    return false;
  return message.agentResult !== undefined || isSenderArrival(message.sender);
}
