import type { StoreApi } from "zustand";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import type { Skill } from "@arden-hq/protocol/skills";
import type { HistoryPage } from "@/api/chat";
import type { SpaceDetail, SpacesOverview } from "@/api/spaces";
import type { InboxView } from "@/api/inbox";
import type { Space, SessionListItem } from "@/api/types";
import type { ApprovalAddress } from "@/domain/approval/approvalSnapshot";
import type {
  DecisionAddress,
  DecisionAttempt,
  DecisionRead,
  DecisionReceipt,
  FreshAsks,
  FreshRead
} from "@/stores/decision-receipts";
import type { MessageSourceFocus } from "@/domain/chat/messageSourceFocus";
import type { TriageDomainState, TriageFiling } from "@/stores/triage-domain";
import type { BackgroundAgentsDomainState } from "@/stores/background-agent-domain";
import type { SessionViewState } from "@/stores/session-view";
import type { SpacesDomainState, SpacesLoadPhase } from "@/stores/spaces-domain";
import type {
  CurrentPanel,
  RoutePanel,
  Workspace,
  WorkspaceOpen,
  WorkspacePanel
} from "@/stores/workspace";
import type { ShellLayout } from "@/lib/shell/shellOwnership";
import type { LOAD_PHASE } from "@/lib/data/loadView";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { LocalTranscript } from "@/stores/local-transcript";
import type { AttachedFile, ComposerDraft, DraftSettlement } from "@/stores/composer-draft";
import {
  type MemoryVaultChange,
  type Prefs,
  type SequencedMemoryVaultChange
} from "@/stores/pref-types";
import { type PendingSteer, QUEUED_STATUS, type QueuedMessage } from "@/stores/queue-types";
import {
  type ActivityItem,
  type ActivityItemPatch,
  type ActivityLabel,
  type ApprovalState,
  type BackgroundAgent,
  type PendingConnection
} from "@/stores/activity-types";
import {
  type SessionTodo,
  type TodoMessage,
  type TurnUiState,
  type TurnWorkRequestState,
  type TurnWorkState,
  type UiMessage,
  type UiMessageImage,
  type UiMessagePatch
} from "@/stores/message-types";
import {
  type AgentChatPeekState,
  type ChildChatDraftState,
  type WorkPeekState
} from "@/stores/peek-types";

export type StoreSet = StoreApi<State & Actions>["setState"];

export interface SessionContextBudget {
  model: string;
  hardLimit: number;
  compactionTrigger: number;
}

export interface UsageReading {
  readonly prompt: number;
  readonly completion: number;
  readonly total: number | null;
  readonly cache_read: number | null;
  readonly cache_write: number | null;
  readonly cost: number | null;
  readonly exclusive_cost: number | null;
  readonly contextInputTokens: number | null;
  readonly messageCount: number | null;
  readonly scope: "run" | "tool" | null;
}

export interface UsageSnapshot {
  readonly contextInputTokens: number;
  readonly messageCount: number | null;
  readonly contextBudget: SessionContextBudget | null;
}

export interface SessionUsage {
  contextInputTokens: number;
  contextCachedTokens: number | null;
  observedPromptTokens: number;
  observedCompletionTokens: number;
  observedCacheReadTokens: number;
  observedCacheWriteTokens: number;
  totalTokens: number;
  totalCost: number;
  messageCount: number | null;
  contextBudget: SessionContextBudget | null;
}

interface AutomationStreamDomainState {
  phase: "idle" | "connecting" | "connected" | "reconnecting" | "stale" | "failed";
  statuses: Record<string, string>;
  error: string | null;
  updatedAt: number | null;
}

type InboxPhase =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

interface InboxDomainState {
  view: InboxView | null;
  phase: InboxPhase;
}

export interface State {
  sessions: SessionListItem[];
  sessionView: SessionViewState;
  currentSessionId: string | null;
  pendingSessionId: string | null;
  newChatOpen: boolean;
  pendingNewChatSpaceId: string | null;
  pendingNewChatDraftId: number;
  messages: Map<string, UiMessage>;
  order: string[];
  localTranscript: LocalTranscript;
  transcriptDisplay: Map<string, TranscriptDisplayMeta>;
  activityItemIndex: Map<string, string>;
  activityChildrenIndex: Map<string, string[]>;
  turnWork: Map<string, TurnWorkState>;
  turnWorkRequests: Map<string, TurnWorkRequestState>;
  turnUi: Map<string, TurnUiState>;
  activeRunSessionIds: Set<string>;
  connected: boolean;
  running: boolean;
  blockingWork: boolean;
  error: string | null;
  composers: ReadonlyMap<string, ComposerDraft>;
  workspace: Workspace | null;
  usage: SessionUsage;
  editingId: string | null;
  agentChatPeek: AgentChatPeekState | null;
  workPeek: WorkPeekState | null;
  childChatDraft: ChildChatDraftState | null;
  activeActivityId: string | null;
  currentRunId: string | null;
  acceptedRunObservation: {
    readonly sessionId: string;
    readonly runId: string;
    readonly sequence: number;
  } | null;
  currentTurnId: string | null;
  inputTakenRunId: string | null;
  runStatusLine: string | null;
  skills: Skill[];
  browserPaneHidden: boolean;
  browserPaneExpanded: boolean;
  dismissedFinishedWork: readonly string[];
  automationStream: AutomationStreamDomainState;
  compacting: boolean;
  compactingSince: number | null;
  memoryVaultVersion: number;
  memoryVaultChanges: readonly SequencedMemoryVaultChange[];
  sourceFocus: MessageSourceFocus | null;
  pendingApprovals: ApprovalState[];
  decisionReceipts: readonly DecisionReceipt[];
  pendingConnections: PendingConnection[];
  focusedApproval: { runId: string; toolId: string } | null;
  visibleApproval: { sessionId: string; runId: string; toolId: string } | null;
  queuedMessages: QueuedMessage[];
  pendingSteers: PendingSteer[];
  stoppingRunId: string | null;
  terminalRunIds: Set<string>;
  backgroundAgents: BackgroundAgentsDomainState;
  sessionTodos: Record<string, SessionTodo>;
  prefs: Prefs;
  shellLayout: ShellLayout;
  spaces: SpacesDomainState;
  inbox: InboxDomainState;
  triage: TriageDomainState;
}

export interface Actions {
  setSpaceRecords: (spaces: Space[]) => void;
  upsertSpaceRecord: (space: Space) => void;
  archiveSpaceRecord: (spaceId: string) => void;
  setSessions: (sessions: SessionListItem[]) => void;
  prependSession: (session: SessionListItem) => void;
  patchSession: (session: SessionListItem) => void;
  syncActiveRuns: (
    runs: {
      runId: string | null;
      turnId: string | null;
      sessionId: string;
      status: string | null;
    }[]
  ) => void;
  setCurrentSession: (sessionId: string | null) => void;
  beginNewChatDraft: (spaceId: string | null) => void;
  setHistory: (messages: UiMessage[], page?: HistoryPage) => void;
  prependHistory: (messages: UiMessage[], page?: HistoryPage) => void;
  appendHistoryPage: (
    messages: UiMessage[],
    page: HistoryPage | undefined,
    activeActivityId: string | null
  ) => void;
  setHistoryLoading: (direction: "before" | "after", loading: boolean) => void;
  appendMessage: (message: UiMessage) => void;
  appendLocalMessage: (message: UiMessage) => void;
  removeLocalMessage: (id: string) => void;
  clearLocalTranscript: () => void;
  patchLocalActivityItem: (itemId: string, patch: ActivityItemPatch) => void;
  insertMessageBefore: (message: UiMessage, beforeId: string | null) => void;
  hydrateTurnWork: (
    turnId: string,
    items: UiMessage[],
    work: TurnWorkState,
    evict?: readonly string[]
  ) => void;
  trimLiveWork: (turnId: string, keep: number) => void;
  setTurnWorkRequest: (turnId: string, request: TurnWorkRequestState) => void;
  setTurnUi: (phaseKey: string, patch: Partial<TurnUiState>) => void;
  mutateMessage: (id: string, patch: UiMessagePatch) => void;
  discardMessagesAndActivityItems: (messageIds: string[], activityItemIds: string[]) => void;
  upsertTodoList: (message: TodoMessage, beforeId?: string | null) => void;
  truncateFrom: (id: string) => void;
  setConnected: (connected: boolean) => void;
  setError: (error: string | null) => void;
  patchComposerDraft: (key: string, patch: Partial<ComposerDraft>) => void;
  consumeComposerDraft: (key: string, clear: Partial<ComposerDraft>) => DraftSettlement;
  appendDraftImages: (key: string, images: UiMessageImage[]) => void;
  appendDraftFiles: (key: string, files: ReadonlyArray<AttachedFile>) => void;
  removePendingFile: (index: number) => void;
  setDraft: (draft: string) => void;
  addPendingImages: (images: UiMessageImage[]) => void;
  removePendingImage: (index: number) => void;
  clearPendingImages: () => void;
  setEditingId: (id: string | null) => void;
  setReplyTo: (replyTo: ReadonlyArray<ChatReplyContext> | null) => void;
  setAgentChatPeek: (peek: AgentChatPeekState | null) => void;
  setWorkPeek: (peek: WorkPeekState | null) => void;
  setChildChatDraft: (draft: ChildChatDraftState | null) => void;
  resetUsage: () => void;
  accumulateUsage: (usage: UsageReading) => void;
  updateLiveUsage: (usage: UsageReading) => void;
  openPanel: (open: WorkspaceOpen) => void;
  closePanel: (panel: WorkspacePanel) => void;
  clearPanelTarget: (panel: RoutePanel) => void;
  setPanelCurrent: (panel: CurrentPanel, current: string | null) => void;
  setActiveActivityId: (id: string | null) => void;
  appendActivityItem: (activityId: string, item: ActivityItem) => void;
  mergeActivityItem: (itemId: string, patch: ActivityItemPatch) => boolean;
  finalizeActivity: (activityId: string, label: ActivityLabel, interrupted: boolean) => void;
  addPendingApproval: (approval: ApprovalState, replay: boolean) => void;
  resolvePendingApproval: (address: ApprovalAddress) => void;
  addPendingConnection: (connection: PendingConnection, replay: boolean) => void;
  resolvePendingConnection: (runId: string, toolId: string, connectionId: string) => void;
  startDecision: (attempt: DecisionAttempt) => void;
  failDecision: (attempt: DecisionAttempt) => void;
  answerDecision: (attempt: DecisionAttempt) => void;
  forgetAnsweredDecisions: (sessionId: string, fresh: FreshAsks) => void;
  hearAsk: (address: DecisionAddress | undefined) => void;
  startRead: (read: DecisionRead) => void;
  settleRead: (read: string, fresh: FreshRead | undefined) => void;
  focusApproval: (address: { runId: string; toolId: string } | null) => void;
  addQueuedMessage: (message: QueuedMessage) => void;
  hydrateQueuedMessages: (messages: QueuedMessage[]) => void;
  setQueuedMessageStatus: (
    clientId: string,
    status: typeof QUEUED_STATUS.sending | typeof QUEUED_STATUS.failed
  ) => void;
  removeQueuedMessage: (clientId: string) => void;
  addPendingSteer: (pendingSteer: PendingSteer) => boolean;
  removePendingSteer: (input: { sessionId: string; clientId: string }) => void;
  setAgentSessions: (sessions: SessionListItem[]) => void;
  upsertBackgroundAgent: (agent: BackgroundAgent) => void;
  setSkills: (skills: Skill[]) => void;
  showBrowserPane: () => void;
  hideBrowserPane: () => void;
  setBrowserPaneExpanded: (expanded: boolean) => void;
  dismissFinishedWork: (keys: readonly string[]) => void;
  automationStreamConnecting: () => void;
  automationStreamConnected: () => void;
  automationStreamStale: () => void;
  automationStreamFailed: (error: string) => void;
  automationStreamIdle: () => void;
  automationStreamReset: () => void;
  automationProgress: (taskId: string, status: string) => void;
  automationFinished: (taskId: string) => void;
  memoryVaultChanged: (change?: MemoryVaultChange) => void;
  setSessionTodo: (sessionId: string, todo: SessionTodo | null) => void;
  setCompacting: (compacting: boolean) => void;
  setSourceFocus: (focus: MessageSourceFocus | null) => void;
  setPref: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void;
  setShellLayout: (layout: ShellLayout) => void;
  toggleSidebar: () => void;
  spacesOverviewLoaded: (overview: SpacesOverview) => void;
  setSpacesOverviewPhase: (phase: SpacesLoadPhase) => void;
  spaceDetailLoaded: (detail: SpaceDetail) => void;
  setSpaceDetailPhase: (key: string, phase: SpacesLoadPhase) => void;
  openSpace: (key: string | null) => void;
  inboxLoaded: (view: InboxView) => void;
  setInboxPhase: (phase: InboxPhase) => void;
  inboxMarkedRead: (keys: string[] | null, readAt: string) => void;
  inboxDismissed: (keys: string[] | null) => void;
  setTriageFiling: (sessionId: string, filing: boolean) => void;
  setTriageFiled: (sessionId: string, filed: TriageFiling | undefined) => void;
}
