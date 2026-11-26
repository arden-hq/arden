import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";

export interface CommandApproval {
  readonly cwd: string;
  readonly access: string;
  readonly command: string;
  readonly running: string | null;
  readonly warnings: readonly string[];
}

export function isShellCommandTool(toolName: string): boolean {
  return toolDisplay(toolName).card === "command";
}

function fieldValue(presentation: ApprovalPresentation, label: string): string {
  return presentation.fields.find((field) => field.label === label)?.value.trim() ?? "";
}

export function readCommandApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): CommandApproval | null {
  if (!isShellCommandTool(toolName) || !presentation?.body) return null;
  const cwd = fieldValue(presentation, "CWD");
  const access = fieldValue(presentation, "Access");
  if (!cwd || !access) return null;
  return {
    cwd,
    access,
    command: presentation.body.text,
    running: presentation.fields.find((field) => field.label === "Running")?.value ?? null,
    warnings: presentation.fields
      .filter((field) => field.label === "Warning")
      .map((field) => field.value)
  };
}
