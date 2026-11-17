import type { ServerEvent } from "@arden-hq/protocol";
import {
  chatDecoders,
  type CapabilityProposal,
  type ChangeEvidence
} from "@arden-hq/protocol/chat";
import { isComputerStep, type ComputerStep } from "@arden-hq/protocol/computer";
import { SEMANTIC_KIND_AGENT } from "@/domain/activity/agent";
import {
  appliedFileEditFromToolResultData,
  type AppliedFileEdit
} from "@/stores/applied-file-edit";
import { approvalFactFromToolResultData, type ToolApprovalFact } from "@/stores/approval-fact";
import {
  automationCreatedFromToolResultData,
  type AutomationCreated
} from "@/stores/automation-created";
import { capabilityProposalFromToolResultData } from "@/stores/capability-proposal";
import { childAgentFromToolResultData } from "@/stores/child-agent-metadata";
import {
  codeModeCallsFromToolResultData,
  codeModeTraceFromData,
  type CodeModeTrace
} from "@/stores/code-mode";
import { chatSentFromToolResult, type ChatSent } from "@/domain/chat/sentDoors";
import { cardPaymentFromToolResult, type CardPayment } from "@/domain/approval/vaultCardApproval";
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
import type { ChildAgentRef, SemanticKind } from "@/stores/types";
import { toolDisplay } from "@/domain/tool-display";

export type ToolResultEvent = Extract<ServerEvent, { readonly type: "TOOL_CALL_RESULT" }>;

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
  appliedFileEdit: AppliedFileEdit;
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

interface ToolResultExtension<T> {
  readonly decode: (event: ToolResultEvent) => T | undefined;
  readonly semanticKind?: SemanticKind;
}

type RequiredKind<K extends ToolResultExtensionKey> = K extends keyof AgentExtensionMap
  ? { readonly semanticKind: "agent" }
  : unknown;

type ExtensionTable = {
  readonly [K in ToolResultExtensionKey]: ToolResultExtension<ToolResultExtensionMap[K]> &
    RequiredKind<K>;
};

const TOOL_RESULT_EXTENSIONS: ExtensionTable = {
  changeEvidence: {
    decode: (event) => {
      if (event.data?.change_evidence === undefined) return undefined;
      try {
        const evidence = chatDecoders.changeEvidence(event.data.change_evidence);
        if (evidence.tool_call_id !== event.tool_call_id) return undefined;
        if (event.run_id && evidence.run_id !== event.run_id) return undefined;
        return evidence;
      } catch {
        return undefined;
      }
    }
  },
  approval: { decode: (event) => approvalFactFromToolResultData(event.data) },
  mailSent: { decode: mailSendProofFromToolResult },
  mailDraft: { decode: mailDraftFromToolResult },
  computerStep: {
    decode: (event) => {
      const step = event.data?.["computer"];
      return isComputerStep(step) ? step : undefined;
    }
  },
  childAgent: {
    decode: (event) => childAgentFromToolResultData(event.data),
    semanticKind: SEMANTIC_KIND_AGENT
  },
  capabilityProposal: { decode: (event) => capabilityProposalFromToolResultData(event.data) },
  navigationRequest: { decode: (event) => navigationRequestFromToolResultData(event.data) },
  chatSent: { decode: chatSentFromToolResult },
  cardPayment: { decode: cardPaymentFromToolResult },
  codeModeCalls: { decode: (event) => codeModeCallsFromToolResultData(event.data) },
  codeModeTrace: { decode: (event) => codeModeTraceFromData(event.data) },
  appliedFileEdit: {
    decode: (event) =>
      toolDisplay(event.name).result === "applied_edit"
        ? appliedFileEditFromToolResultData(event.data)
        : undefined
  },
  automationCreated: {
    decode: (event) =>
      toolDisplay(event.name).result === "automation_created" && event.is_error !== true
        ? automationCreatedFromToolResultData(event.data)
        : undefined
  }
};

const EXTENSION_KEYS = Object.keys(TOOL_RESULT_EXTENSIONS) as ReadonlyArray<ToolResultExtensionKey>;

interface DecodedToolResultExtensions {
  readonly fields: Partial<ToolResultExtensionMap>;
  readonly semanticKind: SemanticKind | undefined;
}

export function decodeToolResultExtensions(event: ToolResultEvent): DecodedToolResultExtensions {
  const fields: Partial<ToolResultExtensionMap> = {};
  let semanticKind: SemanticKind | undefined;
  for (const key of EXTENSION_KEYS) {
    if (decodeInto(fields, key, event))
      semanticKind = TOOL_RESULT_EXTENSIONS[key].semanticKind ?? semanticKind;
  }
  return { fields, semanticKind };
}

function decodeInto<K extends ToolResultExtensionKey>(
  fields: Partial<ToolResultExtensionMap>,
  key: K,
  event: ToolResultEvent
): boolean {
  const value = TOOL_RESULT_EXTENSIONS[key].decode(event);
  if (value === undefined) return false;
  fields[key] = value;
  return true;
}
