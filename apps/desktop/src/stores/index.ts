import { create } from "zustand";
import { createChatFlagActions } from "@/stores/chat-flag-actions";
import { createHistoryActions } from "@/stores/history-window";
import { createSessionListActions } from "@/stores/session-list-actions";
import { createTranscriptActions } from "@/stores/transcript-actions";
import { createUsageActions } from "@/stores/usage-actions";
import { DEFAULT_SHELL_LAYOUT, toggledSidebarPrefs } from "@/lib/shell/shellOwnership";
import type { State, Actions } from "@/stores/types";
import {
  reduceClearPanelTarget,
  reduceClosePanel,
  reduceOpenPanel,
  reduceSetPanelCurrent
} from "@/stores/workspace";
import { createComposerDraftActions, loadComposerDrafts } from "@/stores/composer-draft";
import { commitChanged, commitTranscript } from "@/stores/transcript-commit";
import {
  withAppendedActivityItem,
  withFinalizedActivity,
  withMergedActivityItem
} from "@/stores/transcript-rows";
import { isValidPrefValue, loadPrefs, subscribePrefsPersistence } from "@/stores/prefs";
import { initialUsage } from "@/stores/session-cache";
import { createInitialSessionViewState } from "@/stores/session-view";
import {
  createAutomationStreamDomainState,
  reduceAutomationFinished,
  reduceAutomationProgress,
  reduceAutomationStreamConnected,
  reduceAutomationStreamConnecting,
  reduceAutomationStreamFailed,
  reduceAutomationStreamIdle,
  reduceAutomationStreamReset,
  reduceAutomationStreamStale
} from "@/stores/automation-domain";
import {
  createBackgroundAgentsDomainState,
  reduceBackgroundAgentUpsert,
  reduceBackgroundAgentsFromSessions
} from "@/stores/background-agent-domain";
import { syncTranscriptAgentsFromRoster } from "@/stores/transcript-roster-sync";
import {
  createSpacesDomainState,
  reduceOverviewLoaded,
  reduceOverviewPhase,
  reduceDetailLoaded,
  reduceDetailPhase,
  reduceOpenSpace,
  reduceRecordsLoaded,
  reduceRecordUpserted,
  reduceRecordArchived
} from "@/stores/spaces-domain";
import {
  createInboxDomainState,
  reduceInboxLoaded,
  reduceInboxDismissed,
  reduceInboxMarkedRead,
  reduceInboxPhase
} from "@/stores/inbox-domain";
import { appendMemoryVaultChange } from "@/stores/memory-vault-domain";
import { emptyLocalTranscript, withLocalItemPatch } from "@/stores/local-transcript";
import {
  createTriageDomainState,
  reduceTriageFiled,
  reduceTriageFiling
} from "@/stores/triage-domain";
import {
  reduceAnsweredForgotten,
  reduceAskHeard,
  reduceReadSettled,
  reduceReadStarted,
  reduceApprovalRequested,
  reduceApprovalResolved,
  reduceConnectionRequested,
  reduceConnectionResolved,
  reduceDecisionAnswered,
  reduceDecisionFailed,
  reduceDecisionStarted
} from "@/stores/run-asks";
import { reduceCompacting } from "@/stores/run-lifecycle";
import {
  reduceQueuedMessageAdded,
  reduceQueuedMessageRemoved,
  reduceQueuedMessageStatus,
  reduceQueuedMessagesHydrated
} from "@/stores/queued-lifecycle";
import { connectionAddress } from "@/stores/decision-receipts";
import { loadPendingSteers } from "@/stores/pending-steers";
import { loadChildChatDraft } from "@/stores/child-chat-draft";
import { viewState } from "@/stores/view";

export type {
  ActivityItem,
  ApprovalState,
  PendingConnection,
  BackgroundAgent
} from "@/stores/activity-types";
export type { Actions, State } from "@/stores/types";
export type { NotificationLevel } from "@/stores/pref-types";
export type {
  CornerProfile,
  DictationEngine,
  LinkOpenBehavior,
  Prefs,
  ReadingTextSize,
  ReduceMotion,
  ReadingWidth,
  ThemeChoice
} from "@/stores/pref-types";
export type { QueuedMessage } from "@/stores/queue-types";
export type { Role, UiMessage, UiMessageImage } from "@/stores/message-types";
export {
  BROWSER_PANE_MAX_WIDTH,
  BROWSER_PANE_MIN_WIDTH,
  BROWSER_PANE_SNAP_POINTS,
  DEFAULT_PREFS,
  HAND_CAPTURE_BOTH_COMMAND,
  RIGHT_PANEL_SNAP_THRESHOLD_PX,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_SNAP_POINTS,
  SIDEBAR_SNAP_THRESHOLD_PX
} from "@/stores/prefs";

const BROWSER_PANE_CLOSED = { browserPaneHidden: true, browserPaneExpanded: false } as const;

export const useStore = create<State & Actions>((set, get) => ({
  sessions: [],
  sessionView: createInitialSessionViewState(),
  currentSessionId: null,
  pendingSessionId: null,
  newChatOpen: false,
  pendingNewChatSpaceId: null,
  pendingNewChatDraftId: 0,
  messages: new Map(),
  order: [],
  localTranscript: emptyLocalTranscript(),
  transcriptDisplay: new Map(),
  activityItemIndex: new Map(),
  activityChildrenIndex: new Map(),
  turnWork: new Map(),
  turnWorkRequests: new Map(),
  turnUi: new Map(),
  activeRunSessionIds: new Set(),
  sessionCache: new Map(),
  connected: false,
  running: false,
  blockingWork: false,
  error: null,
  composers: loadComposerDrafts(),
  workspace: null,
  usage: initialUsage,
  editingId: null,
  agentChatPeek: null,
  workPeek: null,
  childChatDraft: loadChildChatDraft(),
  activeActivityId: null,
  currentRunId: null,
  acceptedRunObservation: null,
  currentTurnId: null,
  inputTakenRunId: null,
  runStatusLine: null,
  skills: [],
  browserPaneHidden: true,
  browserPaneExpanded: false,
  dismissedFinishedWork: [],
  automationStream: createAutomationStreamDomainState(),
  compacting: false,
  compactingSince: null,
  sourceFocus: null,
  pendingApprovals: [],
  decisionReceipts: [],
  pendingConnections: [],
  focusedApproval: null,
  visibleApproval: null,
  queuedMessages: [],
  pendingSteers: loadPendingSteers(),
  stoppingRunId: null,
  terminalRunIds: new Set(),
  backgroundAgents: createBackgroundAgentsDomainState(),
  sessionTodos: {},
  prefs: loadPrefs(),
  shellLayout: DEFAULT_SHELL_LAYOUT,
  spaces: createSpacesDomainState(),
  inbox: createInboxDomainState(),
  triage: createTriageDomainState(),
  setSpaceRecords: (spaceRecords) =>
    set((s) => ({ spaces: reduceRecordsLoaded(s.spaces, spaceRecords) })),
  upsertSpaceRecord: (space) => set((s) => ({ spaces: reduceRecordUpserted(s.spaces, space) })),
  archiveSpaceRecord: (spaceId) =>
    set((s) => ({ spaces: reduceRecordArchived(s.spaces, spaceId) })),
  ...createSessionListActions(set),
  ...createHistoryActions(set),
  ...createTranscriptActions(set),
  ...createChatFlagActions(set),
  ...createUsageActions(set),
  ...createComposerDraftActions(set),

  openPanel: (open) => {
    set((state) => reduceOpenPanel(state, open));
    viewState().setModalOrigin(null);
  },
  closePanel: (panel) => set((state) => reduceClosePanel(state, panel)),
  clearPanelTarget: (panel) => set((state) => reduceClearPanelTarget(state, panel)),
  setPanelCurrent: (panel, current) => set((state) => reduceSetPanelCurrent(state, panel, current)),

  setWorkPeek: (workPeek) => set({ workPeek }),
  setActiveActivityId: (activeActivityId) => set({ activeActivityId }),

  appendActivityItem: (activityId, item) =>
    set((s) => {
      const existing = s.messages.get(activityId);
      const message = existing && withAppendedActivityItem(existing, item);
      if (!message) return s;
      const messages = new Map(s.messages);
      messages.set(activityId, message);
      return commitChanged(s, messages, [activityId]);
    }),

  mergeActivityItem: (itemId, patch) => {
    let didTouch = false;
    set((s) => {
      const messageId = s.activityItemIndex.get(itemId);
      const held = messageId === undefined ? undefined : s.messages.get(messageId);
      const message = held && withMergedActivityItem(held, itemId, patch);
      if (!held || !message) return s;
      didTouch = true;
      if (message === held) return s;
      const messages = new Map(s.messages);
      messages.set(message.id, message);
      return { ...s, ...commitChanged(s, messages, [message.id]) };
    }, true);
    return didTouch;
  },
  patchLocalActivityItem: (itemId, patch) => {
    get().mergeActivityItem(itemId, patch);
    set((state) => ({
      localTranscript: withLocalItemPatch(state.localTranscript, itemId, patch)
    }));
  },

  finalizeActivity: (activityId, label, interrupted) =>
    set((s) => {
      const existing = s.messages.get(activityId);
      const message = existing && withFinalizedActivity(existing, label, interrupted);
      if (!message) return s;
      const messages = new Map(s.messages);
      messages.set(activityId, message);
      return commitChanged(s, messages, [activityId]);
    }),

  addPendingApproval: (approval, replay) =>
    set((s) => reduceApprovalRequested(s, approval, replay)),
  resolvePendingApproval: (address) => set((s) => reduceApprovalResolved(s, address)),
  addPendingConnection: (connection, replay) =>
    set((s) => reduceConnectionRequested(s, connection, replay)),
  resolvePendingConnection: (runId, toolId, connectionId) =>
    set((s) => reduceConnectionResolved(s, connectionAddress({ runId, toolId, connectionId }))),
  startDecision: (attempt) => set((s) => reduceDecisionStarted(s, attempt)),
  failDecision: (attempt) => set((s) => reduceDecisionFailed(s, attempt)),
  answerDecision: (attempt) => set((s) => reduceDecisionAnswered(s, attempt)),
  forgetAnsweredDecisions: (sessionId, fresh) =>
    set((s) => reduceAnsweredForgotten(s, sessionId, fresh)),
  hearAsk: (address) => set((s) => reduceAskHeard(s, address)),
  startRead: (read) => set((s) => reduceReadStarted(s, read)),
  settleRead: (read, fresh) => set((s) => reduceReadSettled(s, read, fresh)),
  focusApproval: (address) => set({ focusedApproval: address }),

  addQueuedMessage: (message) => set((s) => reduceQueuedMessageAdded(s, message)),
  hydrateQueuedMessages: (messages) => set((s) => reduceQueuedMessagesHydrated(s, messages)),
  setQueuedMessageStatus: (clientId, status) =>
    set((s) => reduceQueuedMessageStatus(s, clientId, status)),
  removeQueuedMessage: (clientId) => set((s) => reduceQueuedMessageRemoved(s, clientId)),
  setAgentSessions: (sessions) =>
    set((s) => {
      const backgroundAgents = reduceBackgroundAgentsFromSessions(s.backgroundAgents, sessions);
      const settled = syncTranscriptAgentsFromRoster(
        s.messages,
        backgroundAgents.rows,
        s.currentSessionId
      );
      return settled
        ? { backgroundAgents, ...commitTranscript(s, { ...settled, order: null }) }
        : { backgroundAgents };
    }),
  upsertBackgroundAgent: (agent) =>
    set((s) => {
      const backgroundAgents = reduceBackgroundAgentUpsert(s.backgroundAgents, agent);
      const settled = syncTranscriptAgentsFromRoster(
        s.messages,
        backgroundAgents.rows,
        s.currentSessionId
      );
      return settled
        ? { backgroundAgents, ...commitTranscript(s, { ...settled, order: null }) }
        : { backgroundAgents };
    }),
  setSessionTodo: (sessionId, todo) =>
    set((s) => {
      const sessionTodos = { ...s.sessionTodos };
      if (todo) sessionTodos[sessionId] = todo;
      else delete sessionTodos[sessionId];
      return { sessionTodos };
    }),
  setSkills: (skills) => set({ skills }),
  showBrowserPane: () => set({ browserPaneHidden: false }),
  hideBrowserPane: () => set(BROWSER_PANE_CLOSED),
  setBrowserPaneExpanded: (browserPaneExpanded) => set({ browserPaneExpanded }),
  dismissFinishedWork: (keys) =>
    set((state) => {
      if (keys.length === 0) return {};
      const merged = [...new Set([...state.dismissedFinishedWork, ...keys])];
      return { dismissedFinishedWork: merged.slice(-500) };
    }),
  automationStreamConnecting: () =>
    set((s) => ({
      automationStream: reduceAutomationStreamConnecting(s.automationStream)
    })),
  automationStreamConnected: () =>
    set((s) => ({
      automationStream: reduceAutomationStreamConnected(s.automationStream)
    })),
  automationStreamStale: () =>
    set((s) => ({
      automationStream: reduceAutomationStreamStale(s.automationStream)
    })),
  automationStreamFailed: (error) =>
    set((s) => ({
      automationStream: reduceAutomationStreamFailed(s.automationStream, error)
    })),
  automationStreamIdle: () =>
    set((s) => ({
      automationStream: reduceAutomationStreamIdle(s.automationStream)
    })),
  automationStreamReset: () =>
    set((s) => ({
      automationStream: reduceAutomationStreamReset(s.automationStream)
    })),
  automationProgress: (taskId, status) =>
    set((s) => ({
      automationStream: reduceAutomationProgress(s.automationStream, taskId, status)
    })),
  automationFinished: (taskId) =>
    set((s) => ({
      automationStream: reduceAutomationFinished(s.automationStream, taskId)
    })),
  memoryVaultVersion: 0,
  memoryVaultChanges: [],
  memoryVaultChanged: (change) =>
    set((s) => {
      const memoryVaultChanges = change
        ? appendMemoryVaultChange(s.memoryVaultChanges, change)
        : [];
      if (change && memoryVaultChanges === s.memoryVaultChanges) return {};
      return {
        memoryVaultVersion: s.memoryVaultVersion + 1,
        memoryVaultChanges
      };
    }),
  setCompacting: (compacting) => set((state) => reduceCompacting(state, compacting)),
  setSourceFocus: (sourceFocus) => set({ sourceFocus }),
  setPref: (key, value) =>
    set((s) => {
      if (!isValidPrefValue(key, value)) return {};
      return { prefs: { ...s.prefs, [key]: value } };
    }),
  setShellLayout: (shellLayout) =>
    set((s) =>
      s.shellLayout.compact === shellLayout.compact &&
      s.shellLayout.workspace === shellLayout.workspace
        ? {}
        : { shellLayout }
    ),
  toggleSidebar: () =>
    set((s) => {
      return { prefs: toggledSidebarPrefs(s.prefs) };
    }),
  spacesOverviewLoaded: (overview) =>
    set((s) => ({ spaces: reduceOverviewLoaded(s.spaces, overview) })),
  setSpacesOverviewPhase: (phase) => set((s) => ({ spaces: reduceOverviewPhase(s.spaces, phase) })),
  spaceDetailLoaded: (detail) => set((s) => ({ spaces: reduceDetailLoaded(s.spaces, detail) })),
  setSpaceDetailPhase: (key, phase) =>
    set((s) => ({ spaces: reduceDetailPhase(s.spaces, key, phase) })),
  openSpace: (key) => set((s) => ({ spaces: reduceOpenSpace(s.spaces, key) })),
  inboxLoaded: (view) => set((s) => ({ inbox: reduceInboxLoaded(s.inbox, view) })),
  setInboxPhase: (phase) => set((s) => ({ inbox: reduceInboxPhase(s.inbox, phase) })),
  inboxMarkedRead: (keys, readAt) =>
    set((s) => ({ inbox: reduceInboxMarkedRead(s.inbox, keys, readAt) })),
  inboxDismissed: (keys) => set((s) => ({ inbox: reduceInboxDismissed(s.inbox, keys) })),
  setTriageFiling: (sessionId, filing) =>
    set((s) => ({ triage: reduceTriageFiling(s.triage, sessionId, filing) })),
  setTriageFiled: (sessionId, filed) =>
    set((s) => ({ triage: reduceTriageFiled(s.triage, sessionId, filed) }))
}));

subscribePrefsPersistence(useStore);

export const getState = useStore.getState;
export const setState = useStore.setState;

if (import.meta.env.DEV) {
  window.__ardenStore = useStore;
}
