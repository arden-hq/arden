import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";

export function siteGrantScope(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): string | undefined {
  if (toolDisplay(toolName).card !== TOOL_DISPLAY_CARD.siteGrant) return undefined;
  return presentation?.fields.find((field) => field.label === APPROVAL_FIELD_LABEL.site)?.value;
}
