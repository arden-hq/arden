import {
  chatDecoders,
  type CapabilityCandidate,
  type CapabilityProposal,
  type ChangeEvidence
} from "@arden-hq/protocol/chat";
import { isComputerStep, type ComputerStep } from "@arden-hq/protocol/computer";
import { TOOL_DISPLAY_RESULT } from "@arden-hq/protocol/tools";
import { isRecord } from "@arden-hq/std/json";
import { SEMANTIC_KIND_AGENT } from "@/domain/activity/agent";
import { cardPaymentFromToolResult, type CardPayment } from "@/domain/approval/vaultCardApproval";
import { chatSentFromToolResult, type ChatSent } from "@/domain/chat/sentDoors";
import { toolDisplay } from "@/domain/tool-display";
import type { ChildAgentRef, SemanticKind } from "@/stores/activity-types";
import {
  codeModeCallsFromToolResultData,
  codeModeTraceFromData,
  type CodeModeTrace
} from "@/stores/code-mode";
import {
  mailDraftFromToolResult,
  mailSendProofFromToolResult,
  type MailDraftSaved,
  type MailSendProof
} from "@/stores/gmail-receipt";
import {
  navigationRequestFromToolResultData,
  type NavigationRequest
} from "@/stores/navigation-request";
import {
  toolDataOf,
  toolResultOf,
  type ToolResult,
  type ToolResultEvent
} from "@/stores/tool-result-event";

export function childAgentFromToolResultData(data: unknown): ChildAgentRef | undefined {
  if (!data || typeof data !== "object" || !("child_agent" in data)) return undefined;
  let child;
  try {
    child = chatDecoders.childAgentMetadata(data.child_agent);
  } catch (cause) {
    throw new Error("Persisted child-agent metadata is invalid", { cause });
  }
  return {
    sessionRef: child.session_ref,
    mode: child.mode,
    childRunId: child.run_id,
    childSessionId: child.session_id,
    status: child.status
  };
}

interface AutomationCreated {
  readonly automationRef: string;
  readonly name: string;
  readonly nextRunAt: string | null;
}

type ToolApprovalFact =
  | {
      readonly by: "user";
      readonly decision: "approved" | "rejected";
      readonly feedback: string | null;
      readonly edits: ReadonlyArray<{
        readonly field: string;
        readonly label: string;
        readonly from: string;
        readonly to: string;
      }>;
    }
  | { readonly by: "mode" | "helper"; readonly decision: "approved" | "rejected" };

const isApprovalEdit = (
  v: unknown
): v is { field: string; label: string; from: string; to: string } =>
  isRecord(v) &&
  typeof v["field"] === "string" &&
  typeof v["label"] === "string" &&
  typeof v["from"] === "string" &&
  typeof v["to"] === "string";

function approvalFactFromToolResultData(data: unknown): ToolApprovalFact | undefined {
  if (!isRecord(data) || !isRecord(data["approval"])) return undefined;
  const { by, decision, feedback } = data["approval"];
  if (decision !== "approved" && decision !== "rejected") return undefined;
  if (by === "mode" || by === "helper") return { by, decision };
  if (by !== "user") return undefined;
  const edits = Array.isArray(data["approval_edits"])
    ? data["approval_edits"].filter(isApprovalEdit)
    : [];
  return {
    by,
    decision,
    feedback: typeof feedback === "string" && feedback.length > 0 ? feedback : null,
    edits
  };
}

const LOOPBACK_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

function capabilityProposalFromToolResultData(data: unknown): CapabilityProposal | undefined {
  if (!isRecord(data) || !Array.isArray(data["candidates"]) || data["candidates"].length === 0)
    return undefined;
  const rows: CapabilityCandidate[] = [];
  for (const c of data["candidates"]) {
    if (
      !isRecord(c) ||
      typeof c["id"] !== "string" ||
      !c["id"] ||
      typeof c["title"] !== "string" ||
      !c["title"]
    )
      continue;
    if (c["kind"] === "mcp_preset") {
      rows.push({
        kind: "mcp_preset",
        id: c["id"],
        title: c["title"],
        description: typeof c["description"] === "string" ? c["description"] : "",
        setup_url: typeof c["setup_url"] === "string" ? c["setup_url"] : null
      });
    } else if (
      c["kind"] === "mcp_custom" &&
      typeof c["url"] === "string" &&
      (c["url"].startsWith("https://") || LOOPBACK_HTTP.test(c["url"])) &&
      (c["auth"] === "oauth" || c["auth"] === "none" || c["auth"] === "headers")
    ) {
      rows.push({
        kind: "mcp_custom",
        id: c["id"],
        title: c["title"],
        url: c["url"],
        auth: c["auth"]
      });
    }
  }
  return rows.length === 0
    ? undefined
    : { need: typeof data["need"] === "string" ? data["need"] : "", candidates: rows };
}

export interface ConversationExtensionMap {
  capabilityProposal: CapabilityProposal;
  navigationRequest: NavigationRequest;
  chatSent: ChatSent;
}
export interface CallExtensionMap extends ConversationExtensionMap {
  changeEvidence: ChangeEvidence;
  approval: ToolApprovalFact;
  mailSent: MailSendProof;
  mailDraft: MailDraftSaved;
  computerStep: ComputerStep;
  automationCreated: AutomationCreated;
  cardPayment: CardPayment;
  codeModeCalls: ReadonlyArray<string>;
  codeModeTrace: CodeModeTrace;
}
export interface AgentExtensionMap {
  childAgent: ChildAgentRef;
}
export type ConversationExtensionKey = keyof ConversationExtensionMap;
type ToolResultExtensionMap = CallExtensionMap & AgentExtensionMap;

function changeEvidenceFrom(event: ToolResult, data: unknown): ChangeEvidence | undefined {
  const raw = isRecord(data) ? data["change_evidence"] : undefined;
  if (raw === undefined) return undefined;
  try {
    const evidence = chatDecoders.changeEvidence(raw);
    return evidence.tool_call_id === event.tool_call_id ? evidence : undefined;
  } catch {
    return undefined;
  }
}

export function decodeToolResultExtensions(wire: ToolResultEvent): {
  readonly fields: Partial<ToolResultExtensionMap>;
  readonly semanticKind: SemanticKind | null;
} {
  const event = toolResultOf(wire);
  const data = toolDataOf(event.data);
  const childAgent = childAgentFromToolResultData(data);
  const automationCreated =
    toolDisplay(event.name).result === TOOL_DISPLAY_RESULT.automationCreated &&
    event.is_error !== true &&
    isRecord(data) &&
    typeof data["automation_ref"] === "string" &&
    typeof data["name"] === "string"
      ? {
          automationRef: data["automation_ref"],
          name: data["name"],
          nextRunAt: typeof data["next_run_at"] === "string" ? data["next_run_at"] : null
        }
      : undefined;
  const raw: { [K in keyof ToolResultExtensionMap]: ToolResultExtensionMap[K] | undefined } = {
    changeEvidence: changeEvidenceFrom(event, data),
    approval: approvalFactFromToolResultData(data),
    mailSent: mailSendProofFromToolResult(event),
    mailDraft: mailDraftFromToolResult(event),
    computerStep: isComputerStep(data?.["computer"]) ? data["computer"] : undefined,
    childAgent,
    capabilityProposal: capabilityProposalFromToolResultData(data),
    navigationRequest: navigationRequestFromToolResultData(data),
    chatSent: chatSentFromToolResult(event),
    cardPayment: cardPaymentFromToolResult(event),
    codeModeCalls: codeModeCallsFromToolResultData(data),
    codeModeTrace: codeModeTraceFromData(data),
    automationCreated
  };
  const fields: Partial<ToolResultExtensionMap> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) (fields as Record<string, unknown>)[key] = value;
  }
  return { fields, semanticKind: childAgent === undefined ? null : SEMANTIC_KIND_AGENT };
}
