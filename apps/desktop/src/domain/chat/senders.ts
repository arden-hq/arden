import { UI_ROLE } from "@/stores/message-types";
import { INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary";
import { handoffSource } from "@/domain/chat/handoff";
import {
  previewMarkup,
  type InteractionOutcome,
  type InteractionSender
} from "@arden-hq/protocol/chat";
import {
  CHAT_ORIGIN,
  isCommandArrival,
  isInternalWorkMessage,
  isSenderArrival,
  WORK_MESSAGE_SENDER
} from "@arden-hq/protocol/views";
import { ACTOR_NAME, INTERACTION_PREVIEW, SENDER_CAUSE } from "@arden-hq/protocol/chat";
import { endKindOf, isQuietEnd } from "@arden-hq/protocol/runs";
import type { UiMessage } from "@/stores/message-types";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { INTERACTION_REFERENCE_TYPE, INTERACTION_SENDER_KIND } from "@/lib/protocolValues/chat";
import { INTERACTION_OUTCOME } from "@arden-hq/std/message-vocabulary";
import type { AutomationContextMode } from "@arden-hq/protocol/automations";

const AUTOMATION_CONTEXT_LABEL: Record<AutomationContextMode, string> = {
  fresh: "Fresh context",
  continue: "Continuing conversation",
  fork: "A copy of the chat"
};

export const SENDER_KIND = {
  agent: "agent",
  automation: "automation",
  workflow: "workflow",
  command: "command"
} as const;
type SenderKind = (typeof SENDER_KIND)[keyof typeof SENDER_KIND];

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
  return sender.from.source === INTERACTION_SOURCE.workflow ? "workflow" : "agent";
}

export function senderDrawsRow(sender: InteractionSender): boolean {
  switch (sender.from.source) {
    case INTERACTION_SOURCE.agent:
      return true;
    case INTERACTION_SOURCE.workflow:
    case INTERACTION_SOURCE.tool:
      return sender.kind !== INTERACTION_SENDER_KIND.assignment;
    case INTERACTION_SOURCE.automation:
    case INTERACTION_SOURCE.harness:
      return false;
  }
}

export function isInternalWork(message: UiMessage | undefined): boolean {
  if (message?.role !== UI_ROLE.user || message.sender === null) return false;
  return isInternalWorkMessage({
    role: ROLE.interaction,
    forwarded: message.forwardedFrom !== null,
    carriesWork:
      message.communication !== null || message.update !== null || message.agentResult !== null,
    sender: {
      kind: WORK_MESSAGE_SENDER.attributed,
      sender: message.sender,
      origin:
        message.fromChat === null
          ? { kind: CHAT_ORIGIN.direct }
          : { kind: CHAT_ORIGIN.fromChat, sessionRef: message.fromChat.sessionRef }
    }
  });
}

export function agentVerb(
  sender: Pick<SenderRowModel, "isReport" | "isProgress" | "outcome">
): string {
  switch (sender.outcome) {
    case null:
    case INTERACTION_OUTCOME.completed:
      if (sender.isReport) return "finished";
      return sender.isProgress ? "sent an update" : "messaged";
    case INTERACTION_OUTCOME.failed:
      return "failed";
    case INTERACTION_OUTCOME.cancelled:
      return "was stopped";
    case INTERACTION_OUTCOME.needsAttention:
      return "stopped before finishing";
    case INTERACTION_OUTCOME.interrupted:
      return "stopped at a restart";
  }
}

export function workflowStopReason(
  sender: Pick<SenderRowModel, "kind" | "outcome" | "preview">
): string | null {
  if (sender.kind !== SENDER_KIND.workflow || sender.outcome !== INTERACTION_OUTCOME.failed)
    return null;
  return inlineLabel(sender.preview);
}

export function senderTone(outcome: InteractionOutcome | null): "danger" | undefined {
  return outcome === null || isQuietEnd(endKindOf(outcome)) ? undefined : "danger";
}

function outcomeOf(sender: InteractionSender | null): InteractionOutcome | null {
  if (sender?.kind !== INTERACTION_SENDER_KIND.completion) return null;
  return sender.outcome === INTERACTION_OUTCOME.completed ? null : sender.outcome;
}

function senderPreviewLine(text: string): string {
  return previewMarkup(text) ?? "";
}

export function senderRowModel(message: UiMessage | undefined): SenderRowModel | null {
  if (message?.role !== UI_ROLE.user && message?.role !== UI_ROLE.automation) return null;
  if (
    message.role === UI_ROLE.user &&
    (message.forwardedFrom !== null || handoffSource(message) !== null || isInternalWork(message))
  )
    return null;
  const sender = message.sender;
  const outcome = outcomeOf(sender);

  if (message.role === UI_ROLE.automation) {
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
      contextLabel: AUTOMATION_CONTEXT_LABEL[automation.contextMode],
      workflowRef: null
    };
  }

  if (sender === null || !isSenderArrival(sender)) return null;
  const kind = arrivalKind(sender);
  const body = message.content;
  return {
    kind,
    label: LABEL[kind],
    name:
      kind === SENDER_KIND.workflow
        ? ""
        : (sender.from.name.kind === ACTOR_NAME.named ? sender.from.name.text.trim() : "") ||
          sender.from.id,
    isReport: sender.kind === INTERACTION_SENDER_KIND.completion,
    isProgress:
      sender.kind === INTERACTION_SENDER_KIND.message &&
      sender.caused_by.kind === SENDER_CAUSE.traced &&
      sender.caused_by.reference.type === INTERACTION_REFERENCE_TYPE.run,
    preview: senderPreviewLine(
      (sender.preview.kind === INTERACTION_PREVIEW.previewed ? sender.preview.text.trim() : "") ||
        body
    ),
    body,
    outcome,
    sessionId: null,
    sessionRef: kind === SENDER_KIND.agent ? sender.from.id : null,
    taskId: null,
    contextLabel: null,
    workflowRef: kind === SENDER_KIND.workflow ? sender.from.id : null
  };
}

export function isRoutineCompletion(message: UiMessage | undefined): boolean {
  if (
    message?.role !== UI_ROLE.user ||
    message.forwardedFrom !== null ||
    handoffSource(message) !== null ||
    isInternalWork(message)
  )
    return false;
  const sender = message.sender;
  return (
    isSenderArrival(sender ?? undefined) &&
    sender?.kind === INTERACTION_SENDER_KIND.completion &&
    senderTone(outcomeOf(sender)) === undefined
  );
}

export function hasSenderRow(message: UiMessage | undefined): boolean {
  if (message?.role === UI_ROLE.automation) return true;
  if (
    message?.role !== UI_ROLE.user ||
    message.forwardedFrom !== null ||
    handoffSource(message) !== null ||
    isInternalWork(message)
  )
    return false;
  return message.agentResult !== null || isSenderArrival(message.sender ?? undefined);
}
