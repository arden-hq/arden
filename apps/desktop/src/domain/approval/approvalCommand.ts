import { presentationBody } from "@/domain/approval/approvalFields";
import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";

const COMMAND_FIELD_LABEL = {
  cwd: "CWD",
  access: "Access",
  running: "Running",
  warning: "Warning"
} as const;

type CommandFieldLabel = (typeof COMMAND_FIELD_LABEL)[keyof typeof COMMAND_FIELD_LABEL];

export interface CommandApproval {
  readonly cwd: string;
  readonly access: string;
  readonly command: string;
  readonly running: string | null;
  readonly warnings: readonly string[];
}

export function isShellCommandTool(toolName: string): boolean {
  return toolDisplay(toolName).card === TOOL_DISPLAY_CARD.command;
}

function fieldValue(presentation: ApprovalPresentation, label: CommandFieldLabel): string {
  return presentation.fields.find((field) => field.label === label)?.value.trim() ?? "";
}

export function readCommandApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): CommandApproval | null {
  if (!isShellCommandTool(toolName) || !presentation?.body) return null;
  const cwd = fieldValue(presentation, COMMAND_FIELD_LABEL.cwd);
  const access = fieldValue(presentation, COMMAND_FIELD_LABEL.access);
  if (!cwd || !access) return null;
  return {
    cwd,
    access,
    command: presentationBody(presentation.body) ?? "",
    running:
      presentation.fields.find((field) => field.label === COMMAND_FIELD_LABEL.running)?.value ??
      null,
    warnings: presentation.fields
      .filter((field) => field.label === COMMAND_FIELD_LABEL.warning)
      .map((field) => field.value)
  };
}
