import type { SpaceTask } from "@arden-hq/protocol/spaces/work";
import type { SessionListItem } from "@arden-hq/protocol/sessions";

export type Json = Record<string, unknown>;

export const MODEL = "gpt-6.1-sol";
export const SPACE = { key: "life", title: "Life", instructions: "Bills, accounts and subscriptions.", conversation: "life-space" } as const;
const EPOCH = Date.UTC(2026, 9, 3, 18, 0);

export const iso = (ms: number) => new Date(ms).toISOString();

export function chatRow(sessionId: string, name: string, minutesAgo: number, extra: Json = {}): Json {
  const at = iso(EPOCH - minutesAgo * 60_000);
  const row: SessionListItem = {
    presentation: { kind: "conversation", role: "topic" },
    session_id: sessionId,
    public_ref: `${sessionId}~ref`,
    started_at: at,
    last_activity: at,
    last_accessed_at: null,
    has_unread: false,
    name,
    message_count: 0,
    space_id: SPACE.key,
    chat_model: MODEL,
    session_type: "chat",
    origin_automation_id: null,
    parent_session_id: null,
    parent_tool_call_id: null,
    parent_message_id: null,
    parent_run_id: null,
    active_run_id: null,
    active_turn_id: null,
    run_status: null,
    checkpoint_seq: 0,
    latest_event_seq: 0,
    is_active: false,
    pending_approvals_count: 0,
    pending_connections_count: 0,
    run_error_code: null,
    run_stop_reason: null
  };
  return { ...row, ...extra };
}

export const CHATS: readonly Json[] = [
  chatRow("life-cards", "Card statements", 10),
  chatRow("life-security", "Account security", 20),
  chatRow("life-cloud", "Cloud bill", 30),
  chatRow("life-subs", "Subscriptions", 40),
  chatRow("life-taxes", "Taxes 2026", 50),
  chatRow(SPACE.conversation, SPACE.title, 6000, { presentation: { kind: "conversation", role: "space" } })
];

export function spaceTask(id: string, text: string, extra: Partial<SpaceTask> = {}): SpaceTask {
  const at = iso(EPOCH);
  const value: SpaceTask = {
    history_revision: null, item_id: id, space_id: SPACE.key, home_session_id: null, runs_in: "background", token_budget: null, stable_key: id.replace(/-/g, "_"), text, body: null, status: "open", activity: "idle", hold: null,
    stop_reason: null, stop_kind: null, owner: "worker", blocked: false, waiting_on: null, due_at: null,
    next_attempt_at: null, created_at: at, updated_at: at, completed_at: null, created_by: "user",
    seq: 1, block_count: 0, sources: [], capture: { basis: "explicit", reason: "Asked for." },
    contract: [], state: null
  };
  return { ...value, ...extra };
}

export const TASKS: readonly SpaceTask[] = [
  spaceTask("t-statement", "Review the September card statement"),
  spaceTask("t-signin", "Check the new sign-in alert"),
  spaceTask("t-cloud", "Top up the cloud account before data is deleted", { owner: "user" }),
  spaceTask("t-renewal", "Cancel the photo app renewal", { owner: "user" })
];

const seg = (text: string, href: string | null = null) => ({ text, source_id: null, href });
export const LETTER: Json = {
  generation: "idle",
  window: { id: "w1", since: "2026-10-04T08:00:00.000Z" },
  headline: "Since your last visit",
  next_at: "2026-10-04T18:00:00.000Z",
  letters: [
    { run_id: "L1", generated_at: "2026-10-04T08:00:00.000Z", window: { since: "2026-10-03T18:00:00.000Z", through: "2026-10-04T08:00:00.000Z" }, sources: [], body: { paragraphs: [
      [seg("Your "), seg("September card statement", "arden:task/t-statement"), seg(" is in; two charges are new.")],
      [seg("A new Mac signed in to your account last night. If it wasn’t you, the steps are in "), seg("the sign-in alert", "arden:task/t-signin"), seg(".")]
    ] } },
    { run_id: "L0", generated_at: "2026-10-03T18:00:00.000Z", window: { since: "2026-10-03T08:00:00.000Z", through: "2026-10-03T18:00:00.000Z" }, sources: [], body: { paragraphs: [
      [seg("The "), seg("cloud account", "arden:task/t-cloud"), seg(" is low; its stored data is deleted in 3 days unless it’s topped up.")]
    ] } }
  ]
};

export const TOOLS = {
  wiki_search: { display_name: "Search Wiki", kind: "tool", source: "_wiki", execution: "runtime" },
  session_read: { display_name: "Read Chat", kind: "tool", source: "_sessions", execution: "runtime" },
  space_board_read: { display_name: "Read Space Board", kind: "tool", source: "_spaces", execution: "runtime" },
  web_search: { display_name: "Web search", kind: "web", source: "_web", execution: "provider" },
  browser_open: { display_name: "Open browser", kind: "browser", source: "_browser", execution: "runtime" },
  browser_snapshot: { display_name: "Inspect browser", kind: "browser", source: "_browser", execution: "runtime" },
  ask_user: { display_name: "Ask you", kind: "tool", source: "_spaces", execution: "runtime" },
  session_search_transcripts: { display_name: "Search Transcripts", kind: "tool", source: "_sessions", execution: "runtime" },
  spawn_agent: { display_name: "Spawn Agent", kind: "agent", source: "_agents", execution: "runtime" },
  file_write: { display_name: "Write file", kind: "tool", source: "_files", execution: "runtime" },
  task_update: { display_name: "Update Task", kind: "tool", source: "_tasks", execution: "runtime" }
} as const;
export type ToolName = keyof typeof TOOLS;
