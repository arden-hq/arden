import { AUTOMATION_PROGRESS_STATUS } from "@/lib/protocolValues/automations";
import { sessionById } from "@/stores/session-sets";
import { daemonClient } from "@/api/daemon";
import { serviceBridge } from "@/lib/desktop/bridge";
import { serviceLifecycle } from "@/lib/desktop/serviceLifecycle";
import { sessionPages } from "@/stores/session-pages";
import { applyTaskWorkChanged, refreshTasks, resyncTaskScopes, useTaskStore } from "@/stores/tasks";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { useCallback, useRef, useState } from "react";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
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
} from "@/actions/session-roster";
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
import { invalidateRunProgress, RUN_PROGRESS_TARGET } from "@/stores/run-progress";
import { useSubscription } from "@/lib/react/useSubscription";
import { APP_DESTINATION_KIND } from "@/lib/protocolValues/misc";
import {
  AUTOMATION_EVENT_TYPE_2,
  NAVIGATION_REQUESTED_EVENT_MODE
} from "@/lib/protocolValues/events";
import { NAVIGATION_ASKED_BY } from "@arden-hq/protocol/common";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { linkedChatId, linkedItemId } from "@/features/automations/lib/eventLinks";
import { linkedSpaceId } from "@/domain/task/taskSpace";
import { SPACE_TASK_SOURCE_KIND } from "@/lib/protocolValues/spaces";
import { AUTOMATION_RUN_OUTCOME } from "@/lib/protocolValues/automations";
import { WORKSPACE_PANEL } from "@/stores/workspace";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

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
  work: resyncTaskScopes,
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
  const active =
    visible.kind === APP_DESTINATION_KIND.session && visible.session_id === event.origin_session_id;
  if (active && event.mode === NAVIGATION_REQUESTED_EVENT_MODE.offer) return;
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
          item.sources.some(
            (source) =>
              source.kind === SPACE_TASK_SOURCE_KIND.chat && source.session_id === sessionId
          )
        )));
  if (related) reread.spaceDetail(openSpaceKey);
}

function handleAutomationEvent(
  event: AutomationEvent,
  onReset: () => Promise<void> = reconcileAutomationStreamReset
): Promise<void> | undefined {
  if (event.type === AUTOMATION_EVENT_TYPE_2.chatInputCommitted) return undefined;
  publishAutomationEvent(event);
  const store = () => useStore.getState();
  if (event.type === AUTOMATION_EVENT_TYPE_2.automationProgress) {
    store().automationProgress(event.task_id, event.status);
    if (event.status === AUTOMATION_PROGRESS_STATUS.starting) {
      reread.runProjections();
    }
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.automationFinished) {
    store().automationFinished(event.task_id);
    const st = store();
    const auto =
      automationsRemote.get()?.find((candidate) => candidate.task_id === event.task_id) ?? null;
    const toast = automationToast({
      taskId: event.task_id,
      name: auto?.name ?? null,
      failed: event.outcome === AUTOMATION_RUN_OUTCOME.failed,
      runSessionId: linkedChatId(event.run_chat),
      automationsOpen: st.workspace?.panel === WORKSPACE_PANEL.automations
    });
    if (toast) showToast(toast);
    reread.runProjections();
    reread.spacesOverview();
    reread.inbox();
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.sessionCreated) {
    invalidateSessionCollectionsRefreshes();
    const spaceIds = sessionSpaceIds(event.session.session_id, spaceIdOf(event.session.space));
    refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
    reread.questions({
      session_id: event.session.session_id,
      item_id: null,
      space_ids: spaceIds ?? null
    });
    reread.spacesOverview();
    if (backgroundAgentFromSession(event.session)) upsertAgentSessionRow(event.session);
    else if (!isPrimarySessionSuppressed(event.session.session_id)) {
      store().prependSession(event.session);
    }
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.sessionActivity) {
    const local = sessionById(store().sessions, event.session.session_id);
    if (local !== undefined && isReadMarkOnly(local, event.session)) {
      store().patchSession(event.session);
      return undefined;
    }
    invalidateRunProgress({
      kind: RUN_PROGRESS_TARGET.session,
      sessionId: event.session.session_id
    });
    reread.tasks({ runSessionId: event.session.session_id });
    reread.inbox();
    void reconcileVisibleDecisions(event.session.session_id).catch(() => undefined);
    invalidateSessionCollectionsRefreshes();
    const spaceIds = sessionSpaceIds(event.session.session_id, spaceIdOf(event.session.space));
    const spaceless = spaceIds !== undefined && spaceIds.length === 0;
    if (!spaceless) {
      refreshAffectedSpace({ sessionId: event.session.session_id, spaceIds });
      reread.spacesOverview();
    }
    reread.questions({
      session_id: event.session.session_id,
      item_id: null,
      space_ids: spaceIds ?? null
    });
    if (backgroundAgentFromSession(event.session)) upsertAgentSessionRow(event.session);
    else if (!isPrimarySessionSuppressed(event.session.session_id)) {
      store().patchSession(event.session);
    }
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.sessionBlockingWork) {
    reread.tasks({ runSessionId: event.session_id });
    if (store().currentSessionId === event.session_id) {
      useStore.setState({ blockingWork: event.blocking_work });
    }
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.navigationRequested) {
    void applyNavigationRequest(event);
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.mcpServerChanged) {
    reread.connections();
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.entityChanged) {
    applyEntityChanged(event);
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.questionChanged) {
    const itemId = linkedItemId(event.task);
    const task = itemId === null ? undefined : useTaskStore.getState().tasks.get(itemId);
    const spaceIds = task
      ? taskSpaceIds(linkedSpaceId(task.space))
      : sessionSpaceIds(event.session_id);
    reread.questions({
      session_id: event.session_id,
      item_id: itemId,
      space_ids: spaceIds ?? null
    });
    if (itemId !== null) {
      reread.tasks({ itemId });
    }
    refreshAffectedSpace({ sessionId: event.session_id, spaceIds, itemId });
    reread.inbox();
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.taskVisibilityChanged) {
    reread.tasks({ itemId: event.item_id });
    const spaceId = linkedSpaceId(event.space);
    reread.questions({
      session_id: null,
      item_id: event.item_id,
      space_ids: taskSpaceIds(spaceId)
    });
    reread.spacesOverview();
    if (spaceId !== null && useStore.getState().spaces.openSpaceKey === spaceId)
      reread.spaceDetail(spaceId);
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.workChanged) {
    const spaceId = linkedSpaceId(event.space);
    reread.questions({
      session_id: null,
      item_id: event.item_id,
      space_ids: taskSpaceIds(spaceId)
    });
    reread.tasks({ itemId: event.item_id });
    refreshWorkProjections(spaceId);
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.taskProposalChanged) {
    void refreshSpaceProposals(event.space_id);
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.focusChoiceChanged) {
    void refreshFocusChoice(event.space_id, event.question_id);
    reread.questions({ session_id: null, item_id: null, space_ids: [event.space_id] });
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.taskWorkChanged) {
    applyTaskWorkChanged(event);
    reread.tasks({ itemId: event.item_id });
    refreshWorkProjections(linkedSpaceId(event.space));
  } else if (event.type === AUTOMATION_EVENT_TYPE_2.streamReset) {
    return onReset();
  }
  return undefined;
}

function keepCursorOnProjectionFailure(): void {}

function shouldApplyDesktopAutomationEventAfterSnapshot(event: AutomationEvent): boolean {
  return (
    !("replay" in event && event.replay) ||
    (event.type !== AUTOMATION_EVENT_TYPE_2.sessionCreated &&
      event.type !== AUTOMATION_EVENT_TYPE_2.sessionActivity &&
      event.type !== AUTOMATION_EVENT_TYPE_2.sessionBlockingWork)
  );
}

export function useAutomationEvents(): () => void {
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const cursorRef = useRef<number | undefined>(undefined);
  const permanentFailureRef = useRef(false);

  useSubscription(() => {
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
        const seq =
          event.type === AUTOMATION_EVENT_TYPE_2.streamKeepalive ? event.latest_seq : event.seq;
        if (seq !== undefined) {
          cursorRef.current =
            event.type === AUTOMATION_EVENT_TYPE_2.streamReset
              ? seq
              : Math.max(cursorRef.current ?? 0, seq);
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
      if (event.type === AUTOMATION_EVENT_TYPE_2.streamReset) {
        restartingAfterReset = true;
        sequencer.enqueue(event);
        void sequencer.settled().then(() => {
          if (disposed) return;
          cursorRef.current = event.seq;
          controller.abort();
          setReconnectNonce((nonce) => nonce + 1);
        }, keepCursorOnProjectionFailure);
        return false;
      }
      sequencer.enqueue(event);
      return true;
    };

    const onConnect = async () => {
      await sequencer.settled();
      await Promise.all([refreshSessions(), sessionPages.refreshObserved()]);
    };
    const onError = (issue: { kind: OnErrorKind; message: string }) => {
      if (disposed) return;
      switch (issue.kind) {
        case ON_ERROR_KIND.invalid:
          permanentFailureRef.current = true;
          console.error("[arden] Global update stream failed", issue.message);
          store().automationStreamFailed("Updates couldn’t be read.");
          return;
        case ON_ERROR_KIND.unavailable:
          store().automationStreamFailed("Updates are unavailable.");
          return;
        case ON_ERROR_KIND.transient:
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
    if (serviceLifecycle.getSnapshot()?.status === SERVICE_STATUS.failed) {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => {
          console.error("[arden] Local service retry failed", error);
        });
    }
  }, []);
}

const ON_ERROR_KIND = {
  transient: "transient",
  unavailable: "unavailable",
  invalid: "invalid"
} as const;
type OnErrorKind = (typeof ON_ERROR_KIND)[keyof typeof ON_ERROR_KIND];
