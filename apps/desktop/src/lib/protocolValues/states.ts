import type { InboxItem } from "@arden-hq/protocol/inbox";
import type { MobileConversation, MobileConversationItem } from "@arden-hq/protocol/mobile";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import type { TerminalExit } from "@arden-hq/protocol/sessions/terminals";

type FailureItem = Extract<InboxItem, { readonly source: "failure" }>;
type BlockedItem = Extract<InboxItem, { readonly source: "blocked_task" }>;
type UserItem = Extract<MobileConversationItem, { readonly kind: "user" }>;

export const INBOX_FAILURE_ORIGIN = {
  workflow: "workflow",
  automation: "automation",
  task: "task"
} as const satisfies Record<string, FailureItem["origin"]["kind"]>;

export const INBOX_FAILURE_RUN = { unstarted: "unstarted", started: "started" } as const;

export const INBOX_TASK_NUMBERING = {
  unnumbered: "unnumbered",
  numbered: "numbered"
} as const satisfies Record<string, BlockedItem["numbering"]["kind"]>;

export const INBOX_TASK_ASK = { unasked: "unasked", asked: "asked" } as const satisfies Record<
  string,
  BlockedItem["ask"]["kind"]
>;

export const PROPOSAL_SIGNAL = {
  unsignalled: "unsignalled",
  signal: "signal"
} as const satisfies Record<string, TaskProposal["signal"]["kind"]>;

export const PROPOSAL_SENDER = { unnamed: "unnamed", named: "named" } as const;

export const PROPOSAL_BODY = {
  plain: "plain",
  detailed: "detailed"
} as const satisfies Record<string, TaskProposal["body"]["kind"]>;

export const PROPOSAL_PUT_OFF = { in_view: "in_view", put_off: "put_off" } as const;

export const LINK_STATE = { unlinked: "unlinked", linked: "linked" } as const;

export const TITLE_STATE = { untitled: "untitled", titled: "titled" } as const;

export const PLACE_STATE = { unplaced: "unplaced", placed: "placed" } as const;

export const MOBILE_LIVE = {
  idle: "idle",
  running: "running"
} as const satisfies Record<string, MobileConversation["live"]["kind"]>;

export const MOBILE_CLIENT = {
  untracked: "untracked",
  tracked: "tracked"
} as const satisfies Record<string, UserItem["client"]["kind"]>;

export const MOBILE_SPACE_CONVERSATION = { unopened: "unopened", opened: "opened" } as const;

export const MOBILE_DETAIL = { plain: "plain", detailed: "detailed" } as const;

export const RESULT_SUMMARY_STATE = { none: "none", summary: "summary" } as const;

export const PROGRESS_PURPOSE = { none: "none", stated: "stated" } as const;

export const TERMINAL_EXIT = { code: "code", signal: "signal" } as const satisfies Record<
  string,
  TerminalExit["kind"]
>;

export const INBOX_READ_MARK = { unmarked: "unmarked", marked: "marked" } as const satisfies Record<
  string,
  InboxItem["read_mark"]["kind"]
>;
