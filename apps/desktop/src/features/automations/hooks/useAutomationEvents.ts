import { sessionById } from "@/stores/session-sets";
import { daemonClient } from "@/api/daemon";
import { serviceBridge } from "@/lib/desktop/bridge";
import { serviceLifecycle } from "@/lib/desktop/serviceLifecycle";
import { invalidateHomeLetter } from "@/lib/data/homeChanges";
import { publishWorkChange } from "@/lib/data/workChanges";
import { sessionPages } from "@/stores/session-pages";
import { applyTaskWorkChanged, refreshTasks, resyncTaskScopes, useTaskStore } from "@/stores/tasks";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { resyncMountedWorkCollections } from "@/lib/data/workResync";
import { refreshSpaceProposals, resyncProposals } from "@/stores/proposals";
import { refreshFocusChoice, resyncFocusChoices } from "@/stores/focusChoices";
import { applyAppDestination, currentDestination } from "@/actions/navigation";
import { markNavigationOpened } from "@/stores/navigation-request";
import { fetchAutomations } from "@/actions/automations";
import { loadMcpServers } from "@/actions/connections";
import { applyEntityChanged } from "@/actions/entity-changes";
import { fetchSpacesOverview, fetchSpaceDetail, refreshSpaces } from "@/actions/spaces/records";
import { fetchInbox } from "@/actions/inbox-view";
import { reconcileVisibleDecisions } from "@/actions/run-approvals";
import { refreshQuestions } from "@/stores/questions";
import {
  invalidateSessionCollectionsRefreshes,
  upsertAgentSessionRow,
  refreshSessions
} from "@/actions/sessions";
import { isPrimarySessionSuppressed } from "@/stores/suppressed-sessions";
import type { AutomationEvent } from "@/api/automationEvents";
import { invalidateMemoryArtifactCache } from "@/api/memoryArtifacts";
import { runDesktopAutomationEventStreamLoop } from "./desktopEventStream";
import { automationToast } from "@/lib/toast/taskToast";
import { backgroundAgentFromSession } from "@/stores/background-agent-domain";
import { coalesce } from "@/lib/data/coalesce";
import { isReadMarkOnly } from "@/domain/chat/readMark";
import { showToast } from "@/lib/toast/toast";
import { publishAutomationEvent } from "@/lib/data/automationEventTaps";
import { invalidateRunProgress } from "@/stores/run-progress";

interface AutomationProjectionRefreshes {
  automations: () => Promise<void>;
  sessions: () => Promise<void>;
  spaces: () => Promise<void>;
  spacesOverview: () => Promise<boolean>;
  spaceDetail: (key: string) => Promise<boolean>;
  work: () => Promise<boolean>;
  authority: () => Promise<boolean>;
  connections: () => Promise<void>;
}

interface AutomationEventSequencerOptions {
  apply: (event: AutomationEvent) => void | Promise<void>;
  onApplied: (event: AutomationEvent) => void;
  onFailure: (error: unknown) => void;
}

function createAutomationEventSequencer({
  apply,
  onApplied,
  onFailure
}: AutomationEventSequencerOptions) {
  let chain: Promise<void> = Promise.resolve();
  let failed = false;

  return {
    enqueue(event: AutomationEvent): void {
      if (failed) return;
      chain = chain.then(async () => {
        await apply(event);
        onApplied(event);
      });
      void chain.catch((error: unknown) => {
        if (failed) return;
        failed = true;
        onFailure(error);
      });
    },
    settled(): Promise<void> {
      return chain;
    }
  };
}

const projectionRefreshes: AutomationProjectionRefreshes = {
  automations: fetchAutomations,
  sessions: refreshSessions,
  spaces: refreshSpaces,
  spacesOverview: fetchSpacesOverview,
  spaceDetail: fetchSpaceDetail,
  work: async () => {
    const [tasks, collections] = await Promise.all([
      resyncTaskScopes(),
      resyncMountedWorkCollections()
    ]);
    return tasks && collections;
  },
  authority: async () => {
    const [proposals] = await Promise.all([resyncProposals(), refreshQuestions()]);
    const choices = await resyncFocusChoices();
    return proposals && choices;
  },
  connections: loadMcpServers
};

async function reconcileAutomationStreamReset(
  refreshes: AutomationProjectionRefreshes = projectionRefreshes
): Promise<void> {
  const state = useStore.getState();
  state.automationStreamReset();
  invalidateMemoryArtifactCache();
  state.memoryVaultChanged();

  const [overviewLoaded, detailLoaded, , , , workSynced, authoritySynced] = await Promise.all([
    refreshes.spacesOverview(),
    state.spaces.openSpaceKey
      ? refreshes.spaceDetail(state.spaces.openSpaceKey)
      : Promise.resolve(true),
    refreshes.automations(),
    refreshes.sessions(),
    refreshes.spaces(),
    refreshes.work(),
    refreshes.authority(),
    refreshes.connections()
  ]);
  if (!overviewLoaded) throw new Error("spaces overview refresh failed after stream reset");
  if (!detailLoaded) throw new Error("open space refresh failed after stream reset");
  if (!workSynced) throw new Error("work resync failed after stream reset");
  if (!authoritySynced) throw new Error("proposal/question resync failed after stream reset");
}

async function applyNavigationRequest(
  event: Extract<AutomationEvent, { type: "navigation_requested" }>
): Promise<void> {
  const visible = currentDestination();
  const active = visible.kind === "session" && visible.session_id === event.origin_session_id;
  if (active && event.mode === "offer") return;
  const result = active ? await applyAppDestination(event.destination) : null;
  if (result?.ok) {
    if (event.tool_call_id) markNavigationOpened(event.tool_call_id);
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

const OVERVIEW_WINDOW_MS = 1_500;

const reread = {
  spacesOverview: () =>
    coalesce("spaces-overview", fetchSpacesOverview, { windowMs: OVERVIEW_WINDOW_MS }),
  inbox: () => coalesce("inbox", fetchInbox),
  spaceDetail: (spaceId: string) =>
    coalesce(`space-detail:${spaceId}`, () => fetchSpaceDetail(spaceId)),
  runProjections: () => coalesce("run-projections", refreshRunProjections),
  questions: (change: Parameters<typeof refreshQuestions>[0]) =>
    coalesce(`questions:${JSON.stringify(change)}`, () => refreshQuestions(change)),
  tasks: (change: Parameters<typeof refreshTasks>[0]) =>
    coalesce(`tasks:${JSON.stringify(change)}`, () => refreshTasks(change)),
  connections: () => coalesce("connections", loadMcpServers)
};

async function refreshRunProjections(): Promise<void> {
  await fetchAutomations();
}

function refreshWorkProjections(spaceId: string | null): void {
  reread.spacesOverview();
  reread.inbox();
  if (spaceId !== null && useStore.getState().spaces.openSpaceKey === spaceId)
    reread.spaceDetail(spaceId);
}

const taskSpaceIds = (spaceId: string | null): string[] => (spaceId === null ? [] : [spaceId]);

function sessionSpaceIds(sessionId: string, spaceId?: string | null): string[] | undefined {
  const previous = selectSessionSpaceKey(useStore.getState(), sessionId);
  if (spaceId === undefined && previous === undefined) return undefined;
  return [...new Set([previous, spaceId].filter((key): key is string => key != null))];
}

function refreshAffectedSpace({
  sessionId,
  spaceIds,
  itemId
}: {
  sessionId?: string | undefined;
  spaceIds?: readonly string[] | undefined;
  itemId?: string | null | undefined;
}): void {
  const { openSpaceKey, detailByKey } = useStore.getState().spaces;
  if (!openSpaceKey) return;
  const detail = detailByKey[openSpaceKey];
  const related =
    spaceIds === undefined ||
    spaceIds.includes(openSpaceKey) ||
    (itemId != null && detail?.work.work_items.some((item) => item.item_id === itemId)) ||
    (sessionId !== undefined &&
      (detail?.sessions.some((session) => session.session_id === sessionId) ||
        detail?.work.work_items.some((item) =>
          item.sources.some((source) => source.kind === "chat" && source.session_id === sessionId)
        )));
  if (related) reread.spaceDetail(openSpaceKey);
}

function handleAutomationEvent(
  event: AutomationEvent,
  onReset: () => Promise<void> = reconcileAutomationStreamReset
): Promise<void> | undefined {
  if (event.type === "chat_input_committed") return undefined;
  publishAutomationEvent(event);
  const store = () => useStore.getState();
  if (event.type === "work_changed") invalidateHomeLetter({ kind: "task", itemId: event.item_id });
  else if (event.type === "question_changed")
    invalidateHomeLetter({ kind: "question", questionId: event.question_id });
  else if (
    ["automation_finished", "session_activity", "session_blocking_work", "stream_reset"].includes(
      event.type
    )
  )
    invalidateHomeLetter("refresh");
  if (event.type === "automation_progress") {
    store().automationProgress(event.task_id, event.status);
    // oxlint-disable-next-line arden/source-contracts -- the status value the server sends, not a shown word
    if (event.status === "starting...") {
      reread.runProjections();
    }
  } else if (event.type === "automation_finished") {
    store().automationFinished(event.task_id);
    const st = store();
    const auto =
      automationsRemote.get()?.find((candidate) => candidate.task_id === event.task_id) ?? null;
    const toast = automationToast({
      taskId: event.task_id,
      name: auto?.name ?? null,
      failed: event.outcome === "failed",
      runSessionId: event.run_session_id ?? null,
      automationsOpen: st.workspace?.panel === "automations"
    });
    if (toast) showToast(toast);
    reread.runProjections();
    reread.spacesOverview();
    reread.inbox();
  } else if (event.type === "session_created") {
    invalidateSessionCollectionsRefreshes();
    const spaceIds = sessionSpaceIds(event.session.session_id, event.session.space_id);
    refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
    reread.questions({ session_id: event.session.session_id, space_ids: spaceIds });
    reread.spacesOverview();
    if (backgroundAgentFromSession(event.session)) upsertAgentSessionRow(event.session);
    else if (!isPrimarySessionSuppressed(event.session.session_id)) {
      store().prependSession(event.session);
    }
  } else if (event.type === "session_activity") {
    const local = sessionById(store().sessions, event.session.session_id);
    if (local !== undefined && isReadMarkOnly(local, event.session)) {
      store().patchSession(event.session);
      return undefined;
    }
    invalidateRunProgress({ sessionId: event.session.session_id });
    reread.tasks({ runSessionId: event.session.session_id });
    reread.inbox();
    void reconcileVisibleDecisions(event.session.session_id).catch(() => undefined);
    invalidateSessionCollectionsRefreshes();
    const spaceIds = sessionSpaceIds(event.session.session_id, event.session.space_id);
    const spaceless = spaceIds !== undefined && spaceIds.length === 0;
    if (!spaceless) {
      refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
      reread.spacesOverview();
    }
    reread.questions({ session_id: event.session.session_id, space_ids: spaceIds });
    if (backgroundAgentFromSession(event.session)) upsertAgentSessionRow(event.session);
    else if (!isPrimarySessionSuppressed(event.session.session_id)) {
      store().patchSession(event.session);
    }
  } else if (event.type === "session_blocking_work") {
    reread.tasks({ runSessionId: event.session_id });
    if (store().currentSessionId === event.session_id) {
      useStore.setState({ blockingWork: event.blocking_work });
    }
  } else if (event.type === "navigation_requested") {
    void applyNavigationRequest(event);
  } else if (event.type === "mcp_server_changed") {
    reread.connections();
  } else if (event.type === "entity_changed") {
    applyEntityChanged(event);
  } else if (event.type === "question_changed") {
    const task = event.item_id ? useTaskStore.getState().tasks.get(event.item_id) : undefined;
    const spaceIds = task ? taskSpaceIds(task.space_id) : sessionSpaceIds(event.session_id);
    reread.questions({ session_id: event.session_id, item_id: event.item_id, space_ids: spaceIds });
    if (event.item_id) {
      reread.tasks({ itemId: event.item_id });
      publishWorkChange(event.item_id);
    }
    refreshAffectedSpace({ sessionId: event.session_id, spaceIds, itemId: event.item_id });
    reread.inbox();
  } else if (event.type === "task_visibility_changed") {
    reread.tasks({ itemId: event.item_id });
    reread.questions({ item_id: event.item_id, space_ids: taskSpaceIds(event.space_id) });
    reread.spacesOverview();
    if (event.space_id !== null && useStore.getState().spaces.openSpaceKey === event.space_id)
      reread.spaceDetail(event.space_id);
  } else if (event.type === "work_changed") {
    reread.questions({ item_id: event.item_id, space_ids: taskSpaceIds(event.space_id) });
    publishWorkChange(event.item_id);
    reread.tasks({ itemId: event.item_id });
    refreshWorkProjections(event.space_id);
  } else if (event.type === "task_proposal_changed") {
    void refreshSpaceProposals(event.space_id);
  } else if (event.type === "focus_choice_changed") {
    void refreshFocusChoice(event.space_id, event.question_id);
    reread.questions({ space_ids: [event.space_id] });
  } else if (event.type === "task_work_changed") {
    applyTaskWorkChanged(event);
    publishWorkChange(event.item_id);
    reread.tasks({ itemId: event.item_id });
    refreshWorkProjections(event.space_id);
  } else if (event.type === "stream_reset") {
    return onReset();
  }
  return undefined;
}

function shouldApplyDesktopAutomationEventAfterSnapshot(event: AutomationEvent): boolean {
  return (
    event.replay !== true ||
    (event.type !== "session_created" &&
      event.type !== "session_activity" &&
      event.type !== "session_blocking_work")
  );
}

export function useAutomationEvents(): () => void {
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const cursorRef = useRef<number | undefined>(undefined);
  const permanentFailureRef = useRef(false);

  useEffect(() => {
    const desktopEvents = daemonClient().events;
    if (permanentFailureRef.current) return;
    const controller = new AbortController();
    let disposed = false;
    let restartingAfterReset = false;
    const store = () => useStore.getState();

    const sequencer = createAutomationEventSequencer({
      apply: async (event) => {
        if (!shouldApplyDesktopAutomationEventAfterSnapshot(event)) return;
        const reconciliation = handleAutomationEvent(event);
        if (reconciliation) await reconciliation;
      },
      onApplied: (event) => {
        if (restartingAfterReset) return;
        const seq = event.type === "stream_keepalive" ? event.latest_seq : event.seq;
        if (seq !== undefined) {
          cursorRef.current =
            event.type === "stream_reset" ? seq : Math.max(cursorRef.current ?? 0, seq);
        }
      },
      onFailure: (error) => {
        if (disposed) return;
        permanentFailureRef.current = true;
        console.error("[arden] Global update projection failed", error);
        store().automationStreamFailed("Updates couldn’t be read.");
        controller.abort();
      }
    });

    const handle = (event: AutomationEvent): boolean => {
      if (restartingAfterReset) return false;
      if (event.type === "stream_reset") {
        restartingAfterReset = true;
        sequencer.enqueue(event);
        void sequencer.settled().then(
          () => {
            if (disposed) return;
            cursorRef.current = event.seq;
            controller.abort();
            setReconnectNonce((nonce) => nonce + 1);
          },
          () => {
            // A projection failure keeps the old cursor and remains actionable.
          }
        );
        return false;
      }
      sequencer.enqueue(event);
      return true;
    };

    const onConnect = async () => {
      await sequencer.settled();
      await Promise.all([refreshSessions(), sessionPages.refreshObserved()]);
    };
    const onError = (issue: { kind: "transient" | "unavailable" | "invalid"; message: string }) => {
      if (disposed) return;
      switch (issue.kind) {
        case "invalid":
          permanentFailureRef.current = true;
          console.error("[arden] Global update stream failed", issue.message);
          store().automationStreamFailed("Updates couldn’t be read.");
          return;
        case "unavailable":
          store().automationStreamFailed("Updates are unavailable.");
          return;
        case "transient":
          store().automationStreamStale();
      }
    };

    void runDesktopAutomationEventStreamLoop({
      desktopEvents,
      signal: controller.signal,
      getAfterSeq: () => cursorRef.current,
      onConnecting: () => store().automationStreamConnecting(),
      onConnect,
      onHealthy: () => {
        if (!disposed) store().automationStreamConnected();
      },
      onEvent: handle,
      onError
    });

    return () => {
      disposed = true;
      controller.abort();
      store().automationStreamIdle();
    };
  }, [reconnectNonce]);

  return useCallback(() => {
    permanentFailureRef.current = false;
    setReconnectNonce((nonce) => nonce + 1);
    if (serviceLifecycle.getSnapshot()?.status === "failed") {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => {
          console.error("[arden] Local service retry failed", error);
        });
    }
  }, []);
}
