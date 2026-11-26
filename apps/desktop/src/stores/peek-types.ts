import type { ValueTable } from "@/lib/valueTable";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { SessionViewState } from "@/stores/session-view";
import type { SessionScoped } from "@/stores/session-cache";

export const MARKDOWN_VIEW = { skill: "skill", file: "file" } as const;

export type MarkdownViewState = { title: string; content: string } & (
  | { kind: typeof MARKDOWN_VIEW.skill; subtitle: string }
  | { kind: typeof MARKDOWN_VIEW.file; path: string }
);

export type CachedSessionState = SessionScoped & { sessionView: SessionViewState };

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

export const CHILD_CHAT_PHASE: ValueTable<ChildChatDraftState["phase"]> = {
  open: "open",
  retry: "retry",
  closing: "closing",
  editing: "editing",
  sending: "sending"
};
