import {
  toolDataOf,
  toolResultOf,
  type ToolResult,
  type ToolResultEvent
} from "@/stores/tool-result-event";
import {
  chatDecoders,
  type CapabilityProposal,
  type ChangeEvidence
} from "@arden-hq/protocol/chat";
import { isComputerStep, type ComputerStep } from "@arden-hq/protocol/computer";
import { SEMANTIC_KIND_AGENT } from "@/domain/activity/agent";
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
import type { ChildAgentRef, SemanticKind } from "@/stores/activity-types";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_RESULT } from "@/lib/protocolValues/tools";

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

interface ToolResultExtension<T> {
  readonly decode: (event: ToolResult) => T | undefined;
}

type ExtensionTable = {
  readonly [K in ToolResultExtensionKey]: ToolResultExtension<ToolResultExtensionMap[K]>;
};

const AGENT_EXTENSIONS: Readonly<Record<keyof AgentExtensionMap, true>> = { childAgent: true };

function isAgentExtension(key: ToolResultExtensionKey): key is keyof AgentExtensionMap {
  return key in AGENT_EXTENSIONS;
}

const TOOL_RESULT_EXTENSIONS: ExtensionTable = {
  changeEvidence: {
    decode: (event) => {
      if (toolDataOf(event.data)?.change_evidence === undefined) return undefined;
      try {
        const evidence = chatDecoders.changeEvidence(toolDataOf(event.data)?.change_evidence);
        if (evidence.tool_call_id !== event.tool_call_id) return undefined;
        return evidence;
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
  childAgent: {
    decode: (event) => childAgentFromToolResultData(toolDataOf(event.data))
  },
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
