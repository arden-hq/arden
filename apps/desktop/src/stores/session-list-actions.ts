import { SESSION_RUN } from "@arden-hq/protocol/sessions";
import { overlayPendingSteers } from "@/stores/history-window";
import type { StoreSet } from "@/stores/store-set";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { approvalsStillAsked, connectionsStillAsked } from "@/stores/decision-receipts";
import { isActiveRunStatus } from "@arden-hq/protocol/runs";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import type { Actions, State } from "@/stores/types";
import { commitRebuilt } from "@/stores/transcript-commit";
import {
  blankSessionView,
  normalizeCachedSessionState,
  pickSessionScoped,
  putSessionCache,
  snapshotSession
} from "@/stores/session-cache";
import { reduceCachePreviewRestored, reduceSessionSelected } from "@/stores/session-view";
import { reduceOpenSpace } from "@/stores/spaces-domain";
import { reduceRunStatus } from "@/stores/run-lifecycle";
import { clearRetainedHistoryContext } from "@/stores/retained-history";
import {
  admitPendingSteer,
  pendingSteerMessages,
  reducePendingSteerRemoved,
  tryPersistPendingSteers
} from "@/stores/pending-steers";

function shareSessionRows(
  prev: import("@/api/types").SessionListItem[],
  next: import("@/api/types").SessionListItem[]
): import("@/api/types").SessionListItem[] {
  const byId = new Map(prev.map((row) => [row.session_id, row]));
  let identical = prev.length === next.length;
  const shared = next.map((row, i) => {
    const existing = byId.get(row.session_id);
    const value = existing === undefined ? row : replaceEqualDeep(existing, row);
    if (value !== prev[i]) identical = false;
    return value;
  });
  return identical ? prev : shared;
}

function activeRunsFromSessions(sessions: import("@/api/types").SessionListItem[]) {
  return sessions.flatMap((session) =>
    session.run.kind === SESSION_RUN.active && isActiveRunStatus(session.run.status)
      ? [
          {
            runId: session.run.run_id,
            turnId: session.run.turn_id,
            sessionId: session.session_id,
            status: session.run.status
          }
        ]
      : []
  );
}

type SessionListActions = Pick<
  Actions,
  | "setSessions"
  | "prependSession"
  | "patchSession"
  | "syncActiveRuns"
  | "setCurrentSession"
  | "beginNewChatDraft"
  | "addPendingSteer"
  | "removePendingSteer"
>;

export function createSessionListActions(set: StoreSet): SessionListActions {
  return {
    setSessions: (sessions) =>
      set((state) => {
        const shared = shareSessionRows(state.sessions, sessions);
        return {
          ...(shared === state.sessions ? {} : { sessions: shared }),
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(shared) })
        };
      }),
    prependSession: (session) =>
      set((state) => {
        if (state.sessions.some((existing) => existing.session_id === session.session_id))
          return {};
        const sessions = [session, ...state.sessions];
        return {
          sessions,
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
        };
      }),
    patchSession: (session) =>
      set((state) => {
        const index = state.sessions.findIndex((row) => row.session_id === session.session_id);
        if (index === -1) {
          const sessions = [session, ...state.sessions];
          return {
            sessions,
            ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
          };
        }
        const existing = state.sessions[index];
        const merged = replaceEqualDeep(existing, { ...existing, ...session });
        if (merged === existing) return {};
        const sessions = state.sessions.with(index, merged);
        return {
          sessions,
          ...reduceRunStatus(state, { activeRuns: activeRunsFromSessions(sessions) })
        };
      }),
    syncActiveRuns: (runs) => set((state) => reduceRunStatus(state, { activeRuns: runs })),
    setCurrentSession: (currentSessionId) => {
      set((state) => {
        const recordedSpaceKey = selectSessionSpaceKey(state, currentSessionId);
        const sessionSpaceKey =
          recordedSpaceKey === undefined ? state.spaces.openSpaceKey : recordedSpaceKey;
        const spaces =
          state.spaces.openSpaceKey === sessionSpaceKey
            ? state.spaces
            : reduceOpenSpace(state.spaces, sessionSpaceKey);
        if (state.currentSessionId === currentSessionId) {
          const patch: Partial<State> = {};
          if (state.pendingSessionId !== null) patch.pendingSessionId = null;
          if (spaces !== state.spaces) patch.spaces = spaces;
          if (currentSessionId && state.pendingNewChatSpaceId !== null)
            patch.pendingNewChatSpaceId = null;
          return patch;
        }
        clearRetainedHistoryContext();
        const cache = new Map(state.sessionCache);
        if (state.currentSessionId)
          putSessionCache(cache, state.currentSessionId, snapshotSession(state), state, [
            currentSessionId
          ]);
        const restored = currentSessionId ? cache.get(currentSessionId) : undefined;
        const view = restored ? normalizeCachedSessionState(restored) : blankSessionView();
        const pendingMessages = pendingSteerMessages(state.pendingSteers, currentSessionId);
        const overlaid = overlayPendingSteers(view.messages, view.order, pendingMessages);
        let sessionView = reduceSessionSelected(state.sessionView, currentSessionId);
        if (currentSessionId && restored) {
          sessionView = reduceCachePreviewRestored(
            {
              ...view.sessionView,
              currentSessionId,
              historyVisit: sessionView.historyVisit
            },
            currentSessionId
          );
        }
        return {
          spaces,
          sessionView,
          currentSessionId: sessionView.currentSessionId,
          pendingSessionId: null,
          pendingNewChatSpaceId: currentSessionId ? null : state.pendingNewChatSpaceId,
          sessionCache: cache,
          ...pickSessionScoped(view),
          pendingApprovals: approvalsStillAsked(view.pendingApprovals, state.decisionReceipts),
          pendingConnections: connectionsStillAsked(
            view.pendingConnections,
            state.decisionReceipts
          ),
          sourceFocus: null,
          ...commitRebuilt(state, overlaid.messages, overlaid.order),
          turnWork: new Map(),
          turnWorkRequests: new Map(),
          turnUi: new Map(),
          activeActivityId: pendingMessages.length === 0 ? view.activeActivityId : null,
          inputTakenRunId: null,
          runStatusLine: null
        };
      });
    },
    beginNewChatDraft: (pendingNewChatSpaceId) =>
      set((state) => ({
        pendingNewChatSpaceId,
        pendingNewChatDraftId: state.pendingNewChatDraftId + 1
      })),
    addPendingSteer: (pendingSteer) => {
      let admitted = false;
      set((state) => {
        const pendingSteers = admitPendingSteer(state.pendingSteers, pendingSteer);
        if (pendingSteers === undefined) return {};
        admitted = true;
        return pendingSteers === state.pendingSteers ? {} : { pendingSteers };
      });
      return admitted;
    },
    removePendingSteer: (input) =>
      set((state) => {
        const pendingSteers = reducePendingSteerRemoved(state.pendingSteers, input);
        if (pendingSteers === state.pendingSteers) return {};
        if (!tryPersistPendingSteers(pendingSteers)) {
          console.warn("[arden] Could not update pending steer recovery storage");
        }
        return { pendingSteers };
      })
  };
}
