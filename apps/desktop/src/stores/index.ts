import { create } from "zustand";
import { isApprovalMode } from "@arden-hq/protocol/permissions";
import { isRecord } from "@arden-hq/std/json";
import { createHistoryActions } from "@/stores/history-window";
import { createSessionListActions } from "@/stores/session-list-actions";
import { createTranscriptActions } from "@/stores/transcript-actions";
import { DEFAULT_SHELL_LAYOUT, toggledSidebarPrefs } from "@/lib/shell/shellOwnership";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { isAgent } from "@/domain/activity/agent";
import { isTerminalAgentStatus } from "@/domain/run/agentStatus";
import type { State, Actions } from "@/stores/types";
import type { ChildChatDraftState } from "@/stores/peek-types";
import type { MemoryVaultChange, SequencedMemoryVaultChange } from "@/stores/pref-types";
import {
  ACTIVITY_ITEM_TASK_STATUS,
  BACKGROUND_AGENT_STATUS,
  type ActivityItem,
  type BackgroundAgent
} from "@/stores/activity-types";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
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
  createBackgroundAgentsDomainState,
  findBackgroundAgentForActivityItem,
  reduceBackgroundAgentUpsert,
  reduceBackgroundAgentsFromSessions
} from "@/stores/background-agent-domain";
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
import { connectionAddress } from "@/stores/decision-receipts";
import { loadPendingSteers } from "@/stores/pending-steers";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { QUEUED_STATUS, type QueuedMessage } from "@/stores/queue-types";
import type { InboxGroup, InboxItem } from "@/api/inbox";
import { viewState } from "@/stores/view";

const CHILD_CHAT_DRAFT_KEY = "arden.desktop.childChatDraft.v1";
const MEMORY_VAULT_CHANGE_CAP = 64;

function decodeChildChatDraft(value: unknown): ChildChatDraftState | undefined {
  if (!isRecord(value)) return undefined;
  const {
    sourceSessionId,
    requestId,
    sessionId,
    phase,
    text,
    clientId,
    submittedText,
    approvalMode
  } = value;
  if (typeof sourceSessionId !== "string" || typeof requestId !== "string") return undefined;
  const base = {
    sourceSessionId,
    requestId,
    sessionId: typeof sessionId === "string" ? sessionId : null
  };
  if (phase === "closing") return { ...base, phase: "closing" };
  if (phase === "open" && typeof sessionId === "string")
    return { ...base, phase: "open", sessionId };
  if (phase === "editing" && typeof text === "string") return { ...base, phase: "editing", text };
  if (
    (phase === "sending" || phase === "retry") &&
    typeof text === "string" &&
    typeof clientId === "string" &&
    typeof submittedText === "string" &&
    isApprovalMode(approvalMode)
  ) {
    return { ...base, phase: "retry", text, clientId, submittedText, approvalMode };
  }
  return undefined;
}

const loadChildChatDraft = (): ChildChatDraftState | null =>
  readStored(CHILD_CHAT_DRAFT_KEY, decodeChildChatDraft) ?? null;

function appendMemoryVaultChange(
  current: readonly SequencedMemoryVaultChange[],
  change: MemoryVaultChange
): readonly SequencedMemoryVaultChange[] {
  if (change.seq == null || current.some((candidate) => candidate.seq === change.seq))
    return current;
  const [oldest] = current;
  if (current.length >= MEMORY_VAULT_CHANGE_CAP && oldest !== undefined && change.seq < oldest.seq)
    return current;
  const next = [...current, { ...change, seq: change.seq }].sort((a, b) => a.seq - b.seq);
  return next.length > MEMORY_VAULT_CHANGE_CAP ? next.slice(-MEMORY_VAULT_CHANGE_CAP) : next;
}

function syncTranscriptAgentsFromRoster(
  messages: ReadonlyMap<string, UiMessage>,
  rows: Record<string, BackgroundAgent>,
  sessionId: string | null
): { messages: Map<string, UiMessage>; changed: string[] } | null {
  if (!sessionId) return null;
  let next: Map<string, UiMessage> | null = null;
  const changed: string[] = [];
  for (const [messageId, message] of messages) {
    if (message.role !== UI_ROLE.activity) continue;
    let items: ActivityItem[] | null = null;
    for (const [index, item] of message.activity.items.entries()) {
      if (!isAgent(item)) continue;
      const agent = findBackgroundAgentForActivityItem(rows, item, sessionId);
      if (!agent || !isTerminalAgentStatus(agent.status)) continue;
      const terminal = agent.status;
      if (item.taskStatus === terminal) continue;
      if (
        item.taskStatus &&
        item.taskStatus !== ACTIVITY_ITEM_TASK_STATUS.running &&
        terminal === BACKGROUND_AGENT_STATUS.interrupted
      )
        continue;
      items ??= message.activity.items.slice();
      items[index] = { ...item, taskStatus: terminal, status: "executed" };
    }
    if (!items) continue;
    next ??= new Map(messages);
    changed.push(messageId);
    next.set(messageId, { ...message, activity: { ...message.activity, items } });
  }
  return next === null ? null : { messages: next, changed };
}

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
  automationStream: { phase: "idle", statuses: {}, error: null, updatedAt: null },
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
  inbox: { view: null, phase: "idle" },
  triage: createTriageDomainState(),
  setSpaceRecords: (spaceRecords) =>
    set((s) => ({ spaces: reduceRecordsLoaded(s.spaces, spaceRecords) })),
  upsertSpaceRecord: (space) => set((s) => ({ spaces: reduceRecordUpserted(s.spaces, space) })),
  archiveSpaceRecord: (spaceId) =>
    set((s) => ({ spaces: reduceRecordArchived(s.spaces, spaceId) })),
  ...createSessionListActions(set),
  ...createHistoryActions(set),
  ...createTranscriptActions(set),
  setConnected: (connected) => set({ connected }),
  setError: (error) => set({ error }),
  setEditingId: (editingId) => set({ editingId }),
  setAgentChatPeek: (agentChatPeek) => set({ agentChatPeek }),
  setChildChatDraft: (childChatDraft) => {
    const ok =
      childChatDraft === null
        ? removeStored(CHILD_CHAT_DRAFT_KEY)
        : writeStored(CHILD_CHAT_DRAFT_KEY, childChatDraft);
    if (ok) set({ childChatDraft });
  },
  resetUsage: () =>
    set((state) => ({ usage: { ...initialUsage, contextBudget: state.usage.contextBudget } })),
  accumulateUsage: (usage) =>
    set((state) => ({
      usage: {
        contextInputTokens: usage.contextInputTokens ?? state.usage.contextInputTokens,
        contextCachedTokens:
          usage.contextInputTokens == null ||
          usage.contextInputTokens === state.usage.contextInputTokens
            ? state.usage.contextCachedTokens
            : null,
        observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
        observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
        observedCacheReadTokens: state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
        observedCacheWriteTokens: state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
        totalTokens:
          state.usage.totalTokens +
          (usage.total ??
            usage.prompt + usage.completion + (usage.cache_read ?? 0) + (usage.cache_write ?? 0)),
        totalCost: state.usage.totalCost + (usage.exclusive_cost ?? usage.cost ?? 0),
        messageCount: usage.messageCount ?? state.usage.messageCount,
        contextBudget: state.usage.contextBudget
      }
    })),
  updateLiveUsage: (usage) =>
    set((state) => ({
      usage:
        usage.scope === "tool"
          ? {
              ...state.usage,
              observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
              observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
              observedCacheReadTokens:
                state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
              observedCacheWriteTokens:
                state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
              totalTokens:
                state.usage.totalTokens +
                (usage.total ??
                  usage.prompt +
                    usage.completion +
                    (usage.cache_read ?? 0) +
                    (usage.cache_write ?? 0)),
              totalCost: state.usage.totalCost + (usage.cost ?? 0)
            }
          : {
              ...state.usage,
              contextInputTokens: usage.contextInputTokens ?? state.usage.contextInputTokens,
              contextCachedTokens:
                usage.contextInputTokens == null
                  ? state.usage.contextCachedTokens
                  : (usage.cache_read ?? null),
              messageCount: usage.messageCount ?? state.usage.messageCount
            }
    })),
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

  addQueuedMessage: (message) =>
    set((s) =>
      s.queuedMessages.length >= QUEUE_CAP ? {} : { queuedMessages: [...s.queuedMessages, message] }
    ),
  hydrateQueuedMessages: (queued) =>
    set((s) => {
      const sending = s.queuedMessages.filter((m) => m.status === QUEUED_STATUS.sending);
      const sendingIds = new Set(sending.map((m) => m.clientId));
      return {
        queuedMessages: [...sending, ...queued.filter((m) => !sendingIds.has(m.clientId))].slice(
          0,
          QUEUE_CAP
        )
      };
    }),
  setQueuedMessageStatus: (clientId, status) =>
    set((s) => ({
      queuedMessages: s.queuedMessages.map((m): QueuedMessage => {
        if (m.clientId !== clientId) return m;
        const base = {
          clientId: m.clientId,
          text: m.text,
          images: m.images,
          sentFrom: m.sentFrom,
          enqueuedAt: m.enqueuedAt
        };
        return status === QUEUED_STATUS.sending
          ? { ...base, status }
          : { ...base, status, failedReason: null };
      })
    })),
  removeQueuedMessage: (clientId) =>
    set((s) => ({ queuedMessages: s.queuedMessages.filter((m) => m.clientId !== clientId) })),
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
      automationStream: {
        ...s.automationStream,
        phase: s.automationStream.phase === "idle" ? "connecting" : "reconnecting",
        error: null,
        updatedAt: Date.now()
      }
    })),
  automationStreamConnected: () =>
    set((s) => ({
      automationStream: {
        ...s.automationStream,
        phase: "connected",
        error: null,
        updatedAt: Date.now()
      }
    })),
  automationStreamStale: () =>
    set((s) => ({
      automationStream: { ...s.automationStream, phase: "stale", updatedAt: Date.now() }
    })),
  automationStreamFailed: (error) =>
    set((s) => ({
      automationStream: { ...s.automationStream, phase: "failed", error, updatedAt: Date.now() }
    })),
  automationStreamIdle: () =>
    set((s) => ({
      automationStream: { ...s.automationStream, phase: "idle", error: null, updatedAt: Date.now() }
    })),
  automationStreamReset: () =>
    set((s) => ({
      automationStream: { ...s.automationStream, statuses: {}, updatedAt: Date.now() }
    })),
  automationProgress: (taskId, status) =>
    set((s) => ({
      automationStream: {
        ...s.automationStream,
        statuses: { ...s.automationStream.statuses, [taskId]: status },
        updatedAt: Date.now()
      }
    })),
  automationFinished: (taskId) =>
    set((s) => {
      if (!(taskId in s.automationStream.statuses)) return {};
      const statuses = { ...s.automationStream.statuses };
      delete statuses[taskId];
      return { automationStream: { ...s.automationStream, statuses, updatedAt: Date.now() } };
    }),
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
  inboxLoaded: (view) => set((s) => ({ inbox: { ...s.inbox, view, phase: "ready" } })),
  setInboxPhase: (phase) => set((s) => ({ inbox: { ...s.inbox, phase } })),
  inboxMarkedRead: (keys, readAt) =>
    set((s) => {
      const { view } = s.inbox;
      if (!view) return {};
      const targeted = keys === null ? null : new Set(keys);
      let clearedCounted = 0;
      const mark = (item: InboxItem): InboxItem => {
        if (!item.unread || (targeted !== null && !targeted.has(item.key))) return item;
        if (item.counted) clearedCounted += 1;
        return { ...item, unread: false, read_mark: { kind: "marked", read_at: readAt } };
      };
      return {
        inbox: {
          ...s.inbox,
          view: {
            ...view,
            groups: view.groups.map((g) => ({ ...g, items: g.items.map(mark) })),
            unread_count: keys === null ? 0 : Math.max(0, view.unread_count - clearedCounted)
          }
        }
      };
    }),
  inboxDismissed: (keys) =>
    set((s) => {
      const { view } = s.inbox;
      if (!view) return {};
      if (keys === null) {
        return {
          inbox: {
            ...s.inbox,
            view: {
              ...view,
              groups: [],
              count: 0,
              unread_count: 0,
              total_items: 0,
              truncated: false
            }
          }
        };
      }
      const targeted = new Set(keys);
      let removedCounted = 0;
      let removedUnreadCounted = 0;
      let removed = 0;
      const groups: InboxGroup[] = view.groups
        .map((group) => {
          const items = group.items.filter((item) => {
            if (!targeted.has(item.key)) return true;
            removed += 1;
            if (item.counted) {
              removedCounted += 1;
              if (item.unread) removedUnreadCounted += 1;
            }
            return false;
          });
          return { ...group, items, count: items.filter((i) => i.counted).length };
        })
        .filter((group) => group.items.length > 0);
      return {
        inbox: {
          ...s.inbox,
          view: {
            ...view,
            groups,
            count: Math.max(0, view.count - removedCounted),
            unread_count: Math.max(0, view.unread_count - removedUnreadCounted),
            total_items: Math.max(0, view.total_items - removed)
          }
        }
      };
    }),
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
