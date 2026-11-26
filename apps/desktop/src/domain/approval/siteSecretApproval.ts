import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { isWebProtocol } from "@/lib/dom/urlProtocol";

export interface SiteSecretApproval {
  readonly origin: string;
  readonly host: string;
  readonly name: string;
  readonly purpose: string | null;
}

export function readSiteSecretApproval(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): SiteSecretApproval | null {
  if (toolDisplay(toolName).card !== TOOL_DISPLAY_CARD.siteSecret || !presentation) return null;
  const field = (label: string) => presentation.fields.find((row) => row.label === label)?.value;
  const origin = field(APPROVAL_FIELD_LABEL.site);
  const name = field(APPROVAL_FIELD_LABEL.secret);
  if (origin === undefined || name === undefined || !URL.canParse(origin)) return null;
  const url = new URL(origin);
  if (!isWebProtocol(url.protocol) || url.origin !== origin) return null;
  return { origin, host: url.host, name, purpose: field(APPROVAL_FIELD_LABEL.reason) ?? null };
}
