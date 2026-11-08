import { handoffSource } from "@/domain/chat/handoff";
import { previewMarkup, type Interaction, type InteractionOutcome } from "@arden-hq/protocol/chat";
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

function arrivalKind(interaction: Interaction): SenderKind {
  if (isCommandArrival(interaction)) return "command";
  return interaction.from.type === "workflow" ? "workflow" : "agent";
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

function outcomeOf(interaction: Interaction | undefined): InteractionOutcome | null {
  if (interaction?.kind !== "completion") return null;
  return interaction.outcome === "completed" ? null : interaction.outcome;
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
      isInternalWorkMessage(message))
  )
    return null;
  const interaction = message.interaction;
  const outcome = outcomeOf(interaction);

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

  if (!isSenderArrival(interaction) || !interaction) return null;
  const kind = arrivalKind(interaction);
  const raw = interaction.content.trim() || message.content;
  const body = raw;
  return {
    kind,
    label: LABEL[kind],
    name: kind === "workflow" ? "" : interaction.from.display_name?.trim() || interaction.from.id,
    isReport: interaction.kind === "completion",
    isProgress: interaction.kind === "message" && interaction.causedBy?.type === "run",
    preview: senderPreviewLine(interaction.preview?.trim() || body),
    body,
    outcome,
    sessionId: null,
    sessionRef: kind === "agent" ? interaction.from.id : null,
    taskId: null,
    contextLabel: null,
    workflowRef: kind === "workflow" ? interaction.from.id : null
  };
}

export function isRoutineCompletion(message: UiMessage | undefined): boolean {
  if (
    message?.role !== "user" ||
    message.forwardedFrom !== undefined ||
    handoffSource(message) !== null ||
    isInternalWorkMessage(message)
  )
    return false;
  const interaction = message.interaction;
  return (
    isSenderArrival(interaction) &&
    interaction?.kind === "completion" &&
    senderTone(outcomeOf(interaction)) === undefined
  );
}

export function hasSenderRow(message: UiMessage | undefined): boolean {
  if (message?.role === "automation") return true;
  if (
    message?.role !== "user" ||
    message.forwardedFrom !== undefined ||
    handoffSource(message) !== null ||
    isInternalWorkMessage(message)
  )
    return false;
  return message.agentResult !== undefined || isSenderArrival(message.interaction);
}
