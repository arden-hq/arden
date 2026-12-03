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
