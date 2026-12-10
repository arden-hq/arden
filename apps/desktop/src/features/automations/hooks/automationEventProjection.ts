import { LINK } from "@arden-hq/protocol";
import type { ActiveRunSummary } from "@arden-hq/protocol/chat";
import { NAVIGATION_ASKED_BY } from "@arden-hq/protocol/common";
import { activeRunId, SESSION_ACTIVITY, SESSION_RUN, spaceIdOf } from "@arden-hq/protocol/sessions";
import { fetchAutomations } from "@/actions/automations";
import { loadMcpServers } from "@/actions/connections";
import { applyEntityChanged } from "@/actions/entity-changes";
import { fetchInbox } from "@/actions/inbox-view";
import { applyAppDestination, currentDestination } from "@/actions/navigation";
import { reconcileVisibleDecisions } from "@/actions/run-approvals";
import {
  invalidateSessionCollectionsRefreshes,
  refreshSessions,
  upsertAgentSessionRow
} from "@/actions/session-roster";
import { fetchSpaceDetail, fetchSpacesOverview, refreshSpaces } from "@/actions/spaces/records";
import type { AutomationEvent } from "@/api/automationEvents";
import { getActiveRunsApi } from "@/api/chat";
import { invalidateMemoryPages } from "@/api/memoryArtifacts";
import type { SessionListItem } from "@/api/types";
import { isReadMarkOnly } from "@/domain/chat/readMark";
import { linkedSpaceId } from "@/domain/task/taskSpace";
import { publishAutomationEvent } from "@/lib/data/automationEventTaps";
import { coalesce } from "@/lib/data/coalesce";
import { automationToast } from "@/lib/toast/taskToast";
import { showToast } from "@/lib/toast/toast";
import { useStore } from "@/stores";
import {
  applyLiveSessionActivity,
  backgroundAgentFromSession,
  backgroundAgentKey,
  clearLiveSessionActivity,
  recordLiveSessionActivity,
  runActivityOf
} from "@/stores/background-agent-domain";
import { refreshFocusChoice, resyncFocusChoices } from "@/stores/focusChoices";
import { markNavigationOpened } from "@/stores/navigation-request";
import { refreshPlanLimits } from "@/stores/plan-limits";
import { refreshQuestions } from "@/stores/questions";
import { invalidateRunProgress } from "@/stores/run-progress";
import { automationsRemote } from "@/stores/server-lists";
import { sessionById } from "@/stores/session-sets";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { isPrimarySessionSuppressed } from "@/stores/suppressed-sessions";
import { applyTaskWorkChanged, refreshTasks, resyncTaskScopes, useTaskStore } from "@/stores/tasks";

export function syncActiveRunsSnapshot(runs: ReadonlyArray<ActiveRunSummary>): void {
  useStore.getState().syncActiveRuns(
    runs.map(({ run_id, turn_id, session_id, status }) => ({
      runId: run_id,
      turnId: turn_id,
      sessionId: session_id,
      status
    }))
  );
}

export async function readActiveRunsSnapshot(): Promise<ReadonlyArray<ActiveRunSummary> | null> {
  try {
    return (await getActiveRunsApi()).active_runs;
  } catch {
    return null;
  }
}

const reread = {
  spacesOverview: () => coalesce("spaces-overview", fetchSpacesOverview, { windowMs: 1_500 }),
  inbox: () => coalesce("inbox", fetchInbox),
  activeRuns: () =>
    coalesce("active-runs", async () => {
      const runs = await readActiveRunsSnapshot();
      if (runs !== null) syncActiveRunsSnapshot(runs);
    }),
  planLimits: () => coalesce("plan-limits", refreshPlanLimits, { windowMs: 15_000 }),
  spaceDetail: (spaceId: string) =>
    coalesce(`space-detail:${spaceId}`, () => fetchSpaceDetail(spaceId)),
  automations: () => coalesce("run-projections", fetchAutomations),
  questions: (change: Parameters<typeof refreshQuestions>[0]) =>
    coalesce(`questions:${JSON.stringify(change)}`, () => refreshQuestions(change)),
  tasks: (change: Parameters<typeof refreshTasks>[0]) =>
    coalesce(`tasks:${JSON.stringify(change)}`, () => refreshTasks(change)),
  connections: () => coalesce("connections", loadMcpServers)
};

function isSettledTransition(
  prev: SessionListItem["run"] | undefined,
  next: SessionListItem["run"]
): boolean {
  return (
    next.kind === SESSION_RUN.settled &&
    (prev === undefined || prev.kind !== SESSION_RUN.settled || prev.run_id !== next.run_id)
  );
}

function sessionSpaceIds(sessionId: string, spaceId?: string | null): string[] | undefined {
  const prev = selectSessionSpaceKey(useStore.getState(), sessionId);
  if (spaceId === undefined && prev === undefined) return undefined;
  return [...new Set([prev, spaceId].filter((k): k is string => k != null))];
}

function refreshOpenSpaceIfMatch(spaceId: string | null): void {
  if (spaceId !== null && useStore.getState().spaces.openSpaceKey === spaceId)
    reread.spaceDetail(spaceId);
}

function spaceHasTaskFromSession(openSpaceKey: string, sessionId: string): boolean {
  for (const task of useTaskStore.getState().tasks.values()) {
    if (linkedSpaceId(task.space) !== openSpaceKey) continue;
    if (task.sources.some((src) => src.kind === "chat" && src.session_id === sessionId))
      return true;
  }
  return false;
}

function refreshAffectedSpace(opts: {
  sessionId?: string | undefined;
  spaceIds?: readonly string[] | undefined;
  itemId?: string | null | undefined;
}): void {
  const state = useStore.getState();
  const { openSpaceKey, detailByKey } = state.spaces;
  if (!openSpaceKey) return;
  if (opts.spaceIds === undefined || opts.spaceIds.includes(openSpaceKey)) {
    reread.spaceDetail(openSpaceKey);
    return;
  }
  const detail = detailByKey[openSpaceKey];
  if (
    opts.sessionId !== undefined &&
    (selectSessionSpaceKey(state, opts.sessionId) === openSpaceKey ||
      (detail?.conversation.kind === "opened" && detail.conversation.session_id === opts.sessionId))
  ) {
    reread.spaceDetail(openSpaceKey);
    return;
  }
  if (opts.itemId != null) {
    const task = useTaskStore.getState().tasks.get(opts.itemId);
    if (task !== undefined && linkedSpaceId(task.space) === openSpaceKey) {
      reread.spaceDetail(openSpaceKey);
      return;
    }
  }
  if (opts.sessionId !== undefined && spaceHasTaskFromSession(openSpaceKey, opts.sessionId)) {
    reread.spaceDetail(openSpaceKey);
  }
}

export class StreamResyncError extends Error {
  override readonly name = "StreamResyncError";
}

async function reconcileStreamReset(): Promise<void> {
  clearLiveSessionActivity();
  const state = useStore.getState();
  state.automationStreamReset();
  invalidateMemoryPages();
  state.memoryVaultChanged();

  const [overviewOk, detailOk, , , activeRuns, , , , workOk, authorityOk] = await Promise.all([
    fetchSpacesOverview(),
    state.spaces.openSpaceKey ? fetchSpaceDetail(state.spaces.openSpaceKey) : Promise.resolve(true),
    fetchAutomations(),
    refreshSessions(),
    readActiveRunsSnapshot(),
    fetchInbox(),
    refreshPlanLimits(),
    refreshSpaces(),
    resyncTaskScopes(),
    refreshQuestions().then(() => resyncFocusChoices()),
    loadMcpServers()
  ]).catch((cause: unknown) => {
    throw new StreamResyncError("a refresh failed after stream reset", { cause });
  });
  if (activeRuns !== null) syncActiveRunsSnapshot(activeRuns);
  if (!overviewOk) throw new StreamResyncError("spaces overview refresh failed after stream reset");
  if (!detailOk) throw new StreamResyncError("open space refresh failed after stream reset");
  if (!workOk) throw new StreamResyncError("work resync failed after stream reset");
  if (!authorityOk) throw new StreamResyncError("question resync failed after stream reset");
}

async function applyNavigationRequest(
  event: Extract<AutomationEvent, { type: "navigation_requested" }>
): Promise<void> {
  const visible = currentDestination();
  const active = visible.kind === "session" && visible.session_id === event.origin_session_id;
  if (active && event.mode === "offer") return;
  const result = active ? await applyAppDestination(event.destination) : null;
  if (result?.ok) {
    if (event.asked_by.kind === NAVIGATION_ASKED_BY.tool_call)
      markNavigationOpened(event.asked_by.tool_call_id);
    return;
  }
  showToast({
    id: `nav:${event.origin_session_id}:${event.seq ?? Date.now()}`,
    title: event.label,
    detail: result ? result.error : undefined,
    status: result ? "failed" : "info",
    target: { kind: "destination", destination: event.destination }
  });
}

export function handleAutomationEvent(event: AutomationEvent): Promise<void> | undefined {
  if (event.type === "chat_input_committed") return undefined;
  publishAutomationEvent(event);
  const store = () => useStore.getState();

  switch (event.type) {
    case "automation_progress":
      store().automationProgress(event.task_id, event.status);
      // oxlint-disable-next-line arden/source-contracts -- wire protocol status string from server
      if (event.status === "starting...") reread.automations();
      return undefined;

    case "automation_finished": {
      store().automationFinished(event.task_id);
      const auto = automationsRemote.get()?.find((c) => c.task_id === event.task_id) ?? null;
      const toast = automationToast({
        taskId: event.task_id,
        name: auto?.name ?? null,
        failed: event.outcome === "failed",
        runSessionId: event.run_chat.kind === LINK.chat ? event.run_chat.session_id : null,
        automationsOpen: store().workspace?.panel === "automations"
      });
      if (toast) showToast(toast);
      reread.automations();
      reread.spacesOverview();
      reread.inbox();
      reread.planLimits();
      return undefined;
    }

    case "session_created": {
      invalidateSessionCollectionsRefreshes();
      const spaceIds = sessionSpaceIds(event.session.session_id, spaceIdOf(event.session.space));
      refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
      reread.questions({
        session_id: event.session.session_id,
        item_id: null,
        space_ids: spaceIds ?? null
      });
      reread.spacesOverview();
      const hydrated = applyLiveSessionActivity(event.session);
      if (backgroundAgentFromSession(hydrated)) {
        upsertAgentSessionRow(hydrated);
        if (hydrated.run.kind === SESSION_RUN.active) reread.activeRuns();
      } else if (!isPrimarySessionSuppressed(hydrated.session_id)) {
        store().prependSession(hydrated);
      }
      return undefined;
    }

    case "session_activity": {
      const local = sessionById(store().sessions, event.session.session_id);
      if (local !== undefined && isReadMarkOnly(local, event.session)) {
        store().patchSession(event.session);
        return undefined;
      }
      invalidateRunProgress({ kind: "session", sessionId: event.session.session_id });
      reread.tasks({ runSessionId: event.session.session_id });
      reread.inbox();
      void reconcileVisibleDecisions(event.session.session_id).catch(() => undefined);
      invalidateSessionCollectionsRefreshes();
      const spaceIds = sessionSpaceIds(event.session.session_id, spaceIdOf(event.session.space));
      if (spaceIds === undefined || spaceIds.length > 0) {
        refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
        reread.spacesOverview();
      }
      reread.questions({
        session_id: event.session.session_id,
        item_id: null,
        space_ids: spaceIds ?? null
      });
      const hydrated = applyLiveSessionActivity(event.session);
      const agent = backgroundAgentFromSession(hydrated);
      if (agent) {
        const key = backgroundAgentKey(agent.sessionId, agent.taskId);
        const prevStatus = store().backgroundAgents.rows[key]?.status;
        upsertAgentSessionRow(hydrated);
        if (prevStatus !== store().backgroundAgents.rows[key]?.status) {
          reread.activeRuns();
          if (hydrated.run.kind === SESSION_RUN.settled) reread.planLimits();
        }
      } else if (!isPrimarySessionSuppressed(hydrated.session_id)) {
        store().patchSession(hydrated);
        if (isSettledTransition(local?.run, hydrated.run)) reread.planLimits();
      }
      return undefined;
    }

    case "session_run_activity": {
      if (!recordLiveSessionActivity(event.session_id, event.activity)) return undefined;
      const update = event.activity;
      const sessionActivity =
        update.kind === SESSION_ACTIVITY.running ? update : { kind: SESSION_ACTIVITY.idle };
      const nextActivity = runActivityOf(sessionActivity);
      const state = store();
      const local = sessionById(state.sessions, event.session_id);
      if (local !== undefined && activeRunId(local.run) === update.run_id) {
        const prev = runActivityOf(local.current_activity);
        const stale =
          prev !== null && prev.run_id === update.run_id && update.sequence < prev.sequence;
        if (!stale) state.patchSession({ ...local, current_activity: sessionActivity });
      }
      for (const agent of Object.values(state.backgroundAgents.rows)) {
        if (agent.childSessionId !== event.session_id) continue;
        if (agent.activeRunId !== update.run_id) continue;
        const stale =
          agent.currentActivity !== null &&
          agent.currentActivity.run_id === update.run_id &&
          update.sequence < agent.currentActivity.sequence;
        if (!stale) state.upsertBackgroundAgent({ ...agent, currentActivity: nextActivity });
      }
      return undefined;
    }

    case "session_blocking_work":
      reread.tasks({ runSessionId: event.session_id });
      if (store().currentSessionId === event.session_id)
        useStore.setState({ blockingWork: event.blocking_work });
      return undefined;

    case "navigation_requested":
      void applyNavigationRequest(event);
      return undefined;

    case "mcp_server_changed":
      reread.connections();
      return undefined;

    case "entity_changed":
      applyEntityChanged(event);
      return undefined;

    case "question_changed": {
      const itemId = event.task.kind === LINK.task ? event.task.item_id : null;
      const task = itemId === null ? undefined : useTaskStore.getState().tasks.get(itemId);
      const taskSpace = task ? linkedSpaceId(task.space) : null;
      const taskSpaceIds = taskSpace === null ? [] : [taskSpace];
      const spaceIds = task ? taskSpaceIds : sessionSpaceIds(event.session_id);
      reread.questions({
        session_id: event.session_id,
        item_id: itemId,
        space_ids: spaceIds ?? null
      });
      if (itemId !== null) reread.tasks({ itemId });
      refreshAffectedSpace({ sessionId: event.session_id, spaceIds, itemId });
      reread.inbox();
      return undefined;
    }

    case "task_visibility_changed":
    case "work_changed": {
      const spaceId = linkedSpaceId(event.space);
      reread.tasks({ itemId: event.item_id });
      reread.questions({
        session_id: null,
        item_id: event.item_id,
        space_ids: spaceId === null ? [] : [spaceId]
      });
      reread.spacesOverview();
      if (event.type === "work_changed") reread.inbox();
      refreshOpenSpaceIfMatch(spaceId);
      return undefined;
    }

    case "focus_choice_changed":
      void refreshFocusChoice(event.space_id, event.question_id);
      reread.questions({ session_id: null, item_id: null, space_ids: [event.space_id] });
      return undefined;

    case "task_work_changed": {
      const spaceId = linkedSpaceId(event.space);
      applyTaskWorkChanged(event);
      reread.tasks({ itemId: event.item_id });
      reread.spacesOverview();
      reread.inbox();
      refreshOpenSpaceIfMatch(spaceId);
      return undefined;
    }

    case "stream_reset":
      return reconcileStreamReset();

    case "record_told":
    case "stream_keepalive":
      return undefined;
  }
}
