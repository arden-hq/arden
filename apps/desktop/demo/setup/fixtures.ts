import type { Automation } from "@arden-hq/protocol/automations";
import type { Space, SpaceDetail, SpaceSummary } from "@arden-hq/protocol/spaces";

export function automationRecord(overrides: Partial<Automation> = {}): Automation {
  return {
    task_id: "auto-1",
    name: "Automation",
    description: null,
    description_source: null,
    prompt: "",
    model: null,
    chat: { kind: "own", session_id: "auto-1-chat" },
    history: "fresh",
    triggers: [],
    enabled: true,
    created_at: "2026-01-01T00:00:00Z",
    last_run_at: null,
    next_run_at: null,
    recent_statuses: [],
    latest_run_id: null,
    last_result: null,
    auto_approve: false,
    running_since: null,
    waiting_on: null,
    waiting_events: 0,
    pending_approvals: null,
    handler: null,
    builtin: false,
    cooldown_minutes: null,
    old_conditions: [],
    tool_scope: "all",
    tool_scope_label: "All tools",
    manual_run: true,
    system: null,
    ...overrides
  };
}

export function spaceRecord(record: Pick<Space, "space_id" | "name"> & Partial<Space>): Space {
  return {
    inference: { enabled: false },
    kind: "ordinary",
    instructions: null,
    instructions_source: null,
    page_path: null,
    mark: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    archived_at: null,
    ...record
  };
}

export function spaceSummary(
  summary: Pick<SpaceSummary, "key" | "title"> & Partial<SpaceSummary>
): SpaceSummary {
  return {
    updated_at: "2026-01-01T00:00:00Z",
    kind: "ordinary",
    page_path: null,
    live: false,
    pinned: false,
    mark: null,
    unseen: null,
    ...summary
  };
}

export function spaceDetail(
  detail: Pick<SpaceDetail, "key" | "title"> & Partial<SpaceDetail>
): SpaceDetail {
  return {
    conversation_session_id: null,
    inference: { enabled: false },
    page_path: null,
    instructions: null,
    agent: null,
    sessions: [],
    work: { results: [], work_items: [], events: [], comments: [], attachments: [] },
    ...detail
  };
}

