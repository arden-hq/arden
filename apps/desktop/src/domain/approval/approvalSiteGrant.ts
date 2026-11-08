import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";

export function siteGrantScope(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): string | undefined {
  if (toolDisplay(toolName).card !== "site_grant") return undefined;
  return presentation?.fields.find((field) => field.label === APPROVAL_FIELD_LABEL.site)?.value;
}
