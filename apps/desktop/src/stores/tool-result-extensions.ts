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

interface ApprovalEdit {
  readonly field: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

type ToolApprovalFact =
  | {
      readonly by: "user";
      readonly decision: "approved" | "rejected";
      readonly feedback: string | null;
      readonly edits: ReadonlyArray<ApprovalEdit>;
    }
  | {
      readonly by: "mode" | "helper";
      readonly decision: "approved" | "rejected";
    };

function isApprovalEdit(value: unknown): value is ApprovalEdit {
  if (!isRecord(value)) return false;
  return (
    typeof value["field"] === "string" &&
    typeof value["label"] === "string" &&
    typeof value["from"] === "string" &&
    typeof value["to"] === "string"
  );
}

function approvalFactFromToolResultData(data: unknown): ToolApprovalFact | undefined {
  if (!isRecord(data) || !isRecord(data["approval"])) return undefined;
  const { by, decision, feedback } = data["approval"];
  if (decision !== "approved" && decision !== "rejected") return undefined;
  if (by === "mode" || by === "helper") return { by, decision };
  if (by !== "user") return undefined;
  return {
    by,
    decision,
    feedback: typeof feedback === "string" && feedback.length > 0 ? feedback : null,
    edits: Array.isArray(data["approval_edits"])
      ? data["approval_edits"].filter(isApprovalEdit)
      : []
  };
}

function automationCreatedFromToolResultData(data: unknown): AutomationCreated | undefined {
  if (!isRecord(data)) return undefined;
  const { automation_ref: automationRef, name, next_run_at: nextRunAt } = data;
  if (typeof automationRef !== "string" || typeof name !== "string") return undefined;
  return { automationRef, name, nextRunAt: typeof nextRunAt === "string" ? nextRunAt : null };
}

const LOOPBACK_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const isServerUrl = (value: unknown): value is string =>
  typeof value === "string" && (value.startsWith("https://") || LOOPBACK_HTTP.test(value));

function capabilityProposalFromToolResultData(data: unknown): CapabilityProposal | undefined {
  if (!isRecord(data) || !Array.isArray(data["candidates"]) || data["candidates"].length === 0)
    return undefined;
  const need = typeof data["need"] === "string" ? data["need"] : "";
  const rows: CapabilityCandidate[] = [];
  for (const candidate of data["candidates"]) {
    if (!isRecord(candidate)) continue;
    const { kind, id, title } = candidate;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      typeof title !== "string" ||
      title.length === 0
    )
      continue;
    if (kind === "mcp_preset") {
      rows.push({
        kind,
        id,
        title,
        description: typeof candidate["description"] === "string" ? candidate["description"] : "",
        setup_url: typeof candidate["setup_url"] === "string" ? candidate["setup_url"] : null
      });
    } else if (kind === "mcp_custom") {
      const { url, auth } = candidate;
      if (isServerUrl(url) && (auth === "oauth" || auth === "none" || auth === "headers"))
        rows.push({ kind, id, title, url, auth });
    }
  }
  return rows.length === 0 ? undefined : { need, candidates: rows };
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

type ToolResultExtensionMap = CallExtensionMap & AgentExtensionMap;
type ToolResultExtensionKey = keyof ToolResultExtensionMap;
export type ConversationExtensionKey = keyof ConversationExtensionMap;

type ExtensionTable = {
  readonly [K in ToolResultExtensionKey]: {
    readonly decode: (event: ToolResult) => ToolResultExtensionMap[K] | undefined;
  };
};

const AGENT_EXTENSIONS: Readonly<Record<keyof AgentExtensionMap, true>> = { childAgent: true };
const isAgentExtension = (key: ToolResultExtensionKey): key is keyof AgentExtensionMap =>
  key in AGENT_EXTENSIONS;

const TOOL_RESULT_EXTENSIONS: ExtensionTable = {
  changeEvidence: {
    decode: (event) => {
      const raw = toolDataOf(event.data)?.change_evidence;
      if (raw === undefined) return undefined;
      try {
        const evidence = chatDecoders.changeEvidence(raw);
        return evidence.tool_call_id === event.tool_call_id ? evidence : undefined;
      } catch {
        return undefined;
      }
    }
  },
  approval: { decode: (event) => approvalFactFromToolResultData(toolDataOf(event.data)) },
  mailSent: { decode: mailSendProofFromToolResult },
  mailDraft: { decode: mailDraftFromToolResult },
  computerStep: {
    decode: (event) => {
      const step = toolDataOf(event.data)?.["computer"];
      return isComputerStep(step) ? step : undefined;
    }
  },
  childAgent: { decode: (event) => childAgentFromToolResultData(toolDataOf(event.data)) },
  capabilityProposal: {
    decode: (event) => capabilityProposalFromToolResultData(toolDataOf(event.data))
  },
  navigationRequest: {
    decode: (event) => navigationRequestFromToolResultData(toolDataOf(event.data))
  },
  chatSent: { decode: chatSentFromToolResult },
  cardPayment: { decode: cardPaymentFromToolResult },
  codeModeCalls: { decode: (event) => codeModeCallsFromToolResultData(toolDataOf(event.data)) },
  codeModeTrace: { decode: (event) => codeModeTraceFromData(toolDataOf(event.data)) },
  automationCreated: {
    decode: (event) =>
      toolDisplay(event.name).result === TOOL_DISPLAY_RESULT.automationCreated &&
      event.is_error !== true
        ? automationCreatedFromToolResultData(toolDataOf(event.data))
        : undefined
  }
};

const EXTENSION_KEYS = Object.keys(TOOL_RESULT_EXTENSIONS) as ReadonlyArray<ToolResultExtensionKey>;

interface DecodedToolResultExtensions {
  readonly fields: Partial<ToolResultExtensionMap>;
  readonly semanticKind: SemanticKind | null;
}

export function decodeToolResultExtensions(wire: ToolResultEvent): DecodedToolResultExtensions {
  const fields: Partial<ToolResultExtensionMap> = {};
  const event = toolResultOf(wire);
  let semanticKind: SemanticKind | null = null;
  for (const key of EXTENSION_KEYS) {
    if (decodeInto(fields, key, event) && isAgentExtension(key)) semanticKind = SEMANTIC_KIND_AGENT;
  }
  return { fields, semanticKind };
}

function decodeInto<K extends ToolResultExtensionKey>(
  fields: Partial<ToolResultExtensionMap>,
  key: K,
  event: ToolResult
): boolean {
  const value = TOOL_RESULT_EXTENSIONS[key].decode(event);
  if (value === undefined) return false;
  fields[key] = value;
  return true;
}
