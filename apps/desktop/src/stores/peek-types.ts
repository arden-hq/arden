import type { ChatApprovalMode } from "@arden-hq/protocol/chat";

export type MarkdownViewState = { title: string; content: string } & (
  | { kind: "skill"; subtitle: string }
  | { kind: "file"; path: string }
);

export interface WorkPeekState {
  readonly sessionId: string;
  readonly turnId: string;
  readonly replyId: string | null;
}

export interface AgentChatPeekState {
  readonly sessionId: string;
  readonly anchorMessageId: string | null;
}

interface ChildChatDraftBase {
  readonly sourceSessionId: string;
  readonly requestId: string;
  readonly sessionId: string | null;
}

export type ChildChatDraftState =
  | (ChildChatDraftBase & { readonly phase: "closing" })
  | (ChildChatDraftBase & { readonly phase: "open"; readonly sessionId: string })
  | (ChildChatDraftBase & { readonly phase: "editing"; readonly text: string })
  | (ChildChatDraftBase & {
      readonly phase: "sending";
      readonly text: string;
      readonly clientId: string;
      readonly submittedText: string;
      readonly approvalMode: ChatApprovalMode;
    })
  | (ChildChatDraftBase & {
      readonly phase: "retry";
      readonly text: string;
      readonly clientId: string;
      readonly submittedText: string;
      readonly approvalMode: ChatApprovalMode;
    });
