import type { ApproveChordHint } from "@/domain/approval/approveChordHint";
import type { NotificationLevel } from "@arden-hq/protocol/notifications";
import type {
  AppSettingsTabId,
  ConnectionAction,
  ConnectionState,
  ToolOutcome
} from "@arden-hq/protocol";
import type {
  AgentMode,
  ApprovalPresentation,
  ChatApprovalMode,
  ChatReplyContext,
  ChatUpdate,
  CommunicationEnvelope,
  HistoryMessage
} from "@arden-hq/protocol/chat";
import type { RuleSavedIn, RunApprovalWork } from "@arden-hq/protocol/runs";
import type { Skill } from "@arden-hq/protocol/skills";
import type { HistoryPage } from "@/api/chat";
import type {
  ChatSentFrom,
  ConnectionArrival,
  InteractionSender,
  TurnToolCallCount
} from "@arden-hq/protocol/chat";
import type { SpaceDetail, SpacesOverview } from "@/api/spaces";
import type { InboxView } from "@/api/inbox";
import type { Space, SessionListItem, TodoListItem } from "@/api/types";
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
import type { AutomationStreamDomainState } from "@/stores/automation-domain";
import type { AgentExtensionMap, CallExtensionMap } from "@/stores/tool-result-extensions";
import type { InboxDomainState, InboxPhase } from "@/stores/inbox-domain";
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
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { SessionScoped } from "@/stores/session-cache";
import type { LocalTranscript } from "@/stores/local-transcript";
import type { AttachedFile, ComposerDraft } from "@/stores/composer-draft";

export interface MemoryVaultChange {
  paths: string[];
  revision: string | null;
  seq: number | null;
}

export interface SequencedMemoryVaultChange extends MemoryVaultChange {
  seq: number;
}

export type SettingsTabId = AppSettingsTabId | "advanced" | "vault";

export type ThemeChoice = "light" | "dark" | "system";
export type LinkOpenBehavior = "system" | "arden";
export type DictationEngine = "chatgpt" | "mac";
export type { NotificationLevel };
const CORNER_PROFILE_IDS = ["round", "square"] as const;
export type CornerProfile = (typeof CORNER_PROFILE_IDS)[number];

export function isCornerProfile(value: unknown): value is CornerProfile {
  return typeof value === "string" && (CORNER_PROFILE_IDS as readonly string[]).includes(value);
}
const READING_WIDTH_IDS = ["narrow", "default", "roomy", "wider", "wide"] as const;
export type ReadingWidth = (typeof READING_WIDTH_IDS)[number];

export function isReadingWidth(value: unknown): value is ReadingWidth {
  return typeof value === "string" && (READING_WIDTH_IDS as readonly string[]).includes(value);
}
const READING_TEXT_SIZE_IDS = ["small", "default", "large"] as const;
export type ReadingTextSize = (typeof READING_TEXT_SIZE_IDS)[number];

export function isReadingTextSize(value: unknown): value is ReadingTextSize {
  return typeof value === "string" && (READING_TEXT_SIZE_IDS as readonly string[]).includes(value);
}
const REDUCE_MOTION_IDS = ["system", "reduce"] as const;
export type ReduceMotion = (typeof REDUCE_MOTION_IDS)[number];

export function isReduceMotion(value: unknown): value is ReduceMotion {
  return typeof value === "string" && (REDUCE_MOTION_IDS as readonly string[]).includes(value);
}

export interface SidebarDock {
  readonly side: "left" | "right";
  readonly y: number;
}

export function isSidebarDock(value: unknown): value is SidebarDock {
  if (typeof value !== "object" || value === null) return false;
  const side: unknown = Reflect.get(value, "side");
  const y: unknown = Reflect.get(value, "y");
  return (side === "left" || side === "right") && typeof y === "number" && Number.isFinite(y);
}

export interface Prefs {
  theme: ThemeChoice;
  accent: string;
  cornerProfile: CornerProfile;
  readingWidth: ReadingWidth;
  reduceMotion: ReduceMotion;
  readingTextSize: ReadingTextSize;
  pinnedSessionIds: string[];
  lastSpaceKey: string | null;
  collapsedGroupKeys: string[];
  sidebarHidden: boolean;
  sidebarDock: SidebarDock;
  sidebarWidth: number;
  browserPaneWidth: number;
  browserAutoScale: boolean;
  notificationLevel: NotificationLevel;
  dictationEngine: DictationEngine;
  linkOpenBehavior: LinkOpenBehavior;
  browserPreviewPosition: { x: number; y: number } | null;
  quickCaptureShortcut: string;
  handCaptureShortcut: string;
  automaticUpdates: boolean;
  /** Arden shows in the notch; off, it is only the chat app and no notch window exists. */
  showInNotch: boolean;
  onboarding: OnboardingStep;
  approveChordHint: ApproveChordHint;
  imageSites: ReadonlyArray<ImageSite>;
}

export interface ImageSite {
  readonly host: string;
  readonly addedAt: string;
}

export type OnboardingStep = "privacy" | "chatgpt" | "models" | "kickoff" | "done";

export type QueuedMessageStatus = "pending" | "sending" | "failed";

export interface QueuedMessage {
  clientId: string;
  text: string;
  images?: UiMessageImage[] | undefined;
  sentFrom?: ChatSentFrom | undefined;
  status: QueuedMessageStatus;
  failedReason?: string | undefined;
  enqueuedAt: number;
}

export interface PendingSteer {
  approvalMode?: ChatApprovalMode | undefined;
  approvalReply?: { readonly runId: string; readonly toolId: string } | undefined;
  sessionId: string;
  message: UserMessage;
}

export type BackgroundAgentStatus =
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "cancel_requested";

export interface BackgroundAgent {
  currentActivity?: import("@arden-hq/protocol/chat").RunActivity | undefined;
  taskId: string;
  activeRunId?: string | undefined;
  latestRunId?: string | undefined;
  latestEventSequence?: number | undefined;
  spaceId?: string | null | undefined;
  agentRef?: string | undefined;
  sessionId: string;
  childSessionId?: string | undefined;
  command: string;
  status: BackgroundAgentStatus;
  detail?: string | undefined;
  resultRef?: string | undefined;
  parentToolCallId?: string | undefined;
  parentRunId?: string | undefined;
  createdAt: number;
  updatedAt: number;
}

export interface ChildAgentRef {
  agentRef?: string | undefined;
  sessionRef?: string | undefined;
  mode?: AgentMode | undefined;
  childRunId?: string | undefined;
  childSessionId?: string | undefined;
  parentToolCallId?: string | undefined;
  status: string;
}

export interface SourceRef {
  provider: string;
  kind: string;
  ref: string;
  title: string;
  url?: string;
  toolCallId?: string;
  use?: "read" | "found" | "work";
  excerpt?: string;
  at?: string;
  by?: string;
  href?: string;
  within?: string;
}

export type Optional<T> = { [K in keyof T]?: T[K] | undefined };

interface ActivityItemBase extends Optional<CallExtensionMap> {
  id: string;
  presentation?: "work" | "conversation" | "status" | undefined;
  toolCallId?: string | undefined;
  toolExecution?: "runtime" | "provider" | undefined;
  kind: string;
  displayName?: string | undefined;
  displayTitle?: string | undefined;
  icon?: string | undefined;
  noun?: string | undefined;
  source?: string | undefined;
  target: string;
  args?: string | undefined;
  result?: string | undefined;
  /** The tool's stored short result line, kept apart from `result`, which holds the full text. */
  preview?: string | undefined;
  compact?: boolean | undefined;
  historyAddress?: { sessionId: string; turnId: string; toolCallId: string } | undefined;
  liveOutput?: string | undefined;
  liveOutputTruncated?: boolean | undefined;
  status?: "ongoing" | "executed" | undefined;
  waiting?: boolean | undefined;
  startedAt?: number | undefined;
  cancelRequested?: boolean | undefined;
  runId?: string | undefined;
  parentToolId?: string | undefined;
  error?: boolean | undefined;
  retryable?: boolean | null | undefined;
  durationMs?: number | undefined;
  outcome?: ToolOutcome | undefined;
  progress?: string | undefined;
  sourceRefs?: SourceRef[] | undefined;
}

interface ToolCallItem extends ActivityItemBase {
  semanticKind?: undefined;
}

export interface AgentCallItem extends ActivityItemBase, Optional<AgentExtensionMap> {
  semanticKind: "agent";
  taskStatus?: "running" | "completed" | "failed" | "cancelled" | "interrupted" | undefined;
}

export interface ScriptCallItem extends ActivityItemBase {
  semanticKind: "code";
}

export type ActivityItem = ToolCallItem | AgentCallItem | ScriptCallItem;

export type SemanticKind = NonNullable<ActivityItem["semanticKind"]>;

export type ActivityItemFields = ActivityItemBase &
  Partial<Omit<AgentCallItem, keyof ActivityItemBase | "semanticKind">> & {
    semanticKind?: SemanticKind | undefined;
  };

export type ActivityItemPatch = Partial<ActivityItemFields>;

export type ActivityLabel = "Calling" | "Called" | "Stopped";

interface ActivityState {
  items: ActivityItem[];
  label: ActivityLabel;
  done: boolean;
}

export interface ApprovalState {
  toolId: string;
  toolName: string;
  presentation?: ApprovalPresentation | undefined;
  path?: string | undefined;
  diff?: string | undefined;
  preview?: string | undefined;
  status: "pending";
  source?: "run" | "deferred" | undefined;
  askedAt?: string | undefined;
  runId?: string | undefined;
  sessionId?: string | undefined;
  action?: string | undefined;
  expiresAt?: string | undefined;
  rulePlaces?: ReadonlyArray<RuleSavedIn> | undefined;
  canAttachFolderToSpace?: boolean | undefined;
  grantFolder?: string | undefined;
  work?: RunApprovalWork | undefined;
}

export interface PendingConnection {
  runId: string;
  decisionDelivery?: "blocking" | "deferred" | undefined;
  sessionId?: string | undefined;
  toolId: string;
  integrationId: string;
  connectionId: string;
  label: string;
  reason: ConnectionState;
  detail: string;
  capability: string;
  action: ConnectionAction;
  settingsTab: string;
  requiredScopes: string[];
  source: "recovery" | "suggestion";
  accountRef?: string | undefined;
}

export interface TodoListState {
  items: TodoListItem[];
  explanation?: string | null | undefined;
}

interface SessionTodo extends TodoListState {
  edited: boolean;
}

export interface TurnWorkState {
  authorityBefore: string | null | undefined;
  ids: string[];
  hasEarlier: boolean;
  hasLater: boolean;
}

interface TurnUiState {
  open: boolean;
}

type TurnWorkRequestIdentity = {
  readonly sessionId: string;
  readonly visit: number;
  readonly authorityBefore: string | null | undefined;
};

export type TurnWorkRequestState = TurnWorkRequestIdentity &
  ({ readonly phase: "loading" } | { readonly phase: "failed"; readonly error: string });

export interface TurnMeta {
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  hasWork?: boolean | undefined;
  hasToolWork?: boolean | undefined;
  toolCalls?: readonly TurnToolCallCount[] | undefined;
  workBefore?: string | null | undefined;
  hasEarlierWork?: boolean | undefined;
}

export interface UiMessageImage {
  mediaType: "image/png" | "image/jpeg";
  data: string;
}

interface UiMessageBase {
  id: string;
  turnId?: string | undefined;
  sourceIndex?: number | undefined;
  sourcePartIndex?: number | undefined;
  sourceMessageId?: string | undefined;
  suppressEntryMotion?: boolean | undefined;
  replacesAnswer?: boolean | undefined;
  beingFixed?: boolean | undefined;
  content: string;
  turn?: TurnMeta | undefined;
}

export type UiMessageSource = Partial<
  Pick<
    UiMessageBase,
    "turnId" | "sourceIndex" | "sourcePartIndex" | "sourceMessageId" | "suppressEntryMotion"
  >
>;

interface ReplyFields {
  replyTo?: ReadonlyArray<ChatReplyContext> | undefined;
}

export type UiMessagePatch = Partial<
  Pick<
    UiMessageBase,
    "content" | "turn" | "turnId" | "sourceMessageId" | "replacesAnswer" | "beingFixed"
  >
> &
  ReplyFields;

interface PromptRowFields extends ReplyFields {
  sentFrom?: ChatSentFrom | undefined;
  images?: UiMessageImage[] | undefined;
  /** Who sent a row the person did not write (a history `interaction` row).
   *  Absent on the person's own words. */
  sender?: InteractionSender | undefined;
  startsTurn?: boolean | undefined;
}

export const UI_ROLE = {
  user: "user",
  automation: "automation",
  assistant: "assistant",
  reasoning: "reasoning",
  activity: "activity",
  todo: "todo",
  status: "status",
  error: "error"
} as const;

interface UserMessage extends UiMessageBase, PromptRowFields {
  role: typeof UI_ROLE.user;
  agentResult?: NonNullable<HistoryMessage["agent_result"]> | undefined;
  communication?: CommunicationEnvelope | undefined;
  update?: ChatUpdate | undefined;
  /** The question this answer from the person settles. An answer taken into a
   *  running turn (`startsTurn: false`) draws as the answered question card; one
   *  that opened its own turn draws nothing. */
  questionAnswerId?: string | undefined;
  continuesWork?: boolean | undefined;
  connection?: ConnectionArrival | undefined;
  fromChat?: { sessionId: string; sessionRef: string } | undefined;
  forwardedFrom?: { sessionId: string; sessionRef: string; messageId: string } | undefined;
  turnShell?: true | undefined;
}

interface AutomationMessage extends UiMessageBase, PromptRowFields {
  role: typeof UI_ROLE.automation;
  automation: {
    taskId: string;
    name: string;
    prompt: string;
    contextMode: "fresh" | "continue" | "fork";
  };
}

export interface AssistantMessage extends UiMessageBase, ReplyFields {
  role: typeof UI_ROLE.assistant;
  assistantPhase?: "commentary" | "final_answer" | undefined;
}

export interface ReasoningMessage extends UiMessageBase {
  role: typeof UI_ROLE.reasoning;
  title?: string | undefined;
}

export interface ActivityMessage extends UiMessageBase {
  role: typeof UI_ROLE.activity;
  activity: ActivityState;
}

export interface TodoMessage extends UiMessageBase {
  role: typeof UI_ROLE.todo;
  todo: TodoListState;
}

interface StatusMessage extends UiMessageBase {
  role: typeof UI_ROLE.status;
}

interface ErrorMessage extends UiMessageBase {
  role: typeof UI_ROLE.error;
  detail?: string | undefined;
}

export type UiMessage =
  | UserMessage
  | AutomationMessage
  | AssistantMessage
  | ReasoningMessage
  | ActivityMessage
  | TodoMessage
  | StatusMessage
  | ErrorMessage;

export type Role = UiMessage["role"];

export type UiMessageOf<R extends Role> = Extract<UiMessage, { role: R }>;

export function hasRole<R extends Role>(message: UiMessage, role: R): message is UiMessageOf<R> {
  return message.role === role;
}

export interface SessionContextBudget {
  model: string;
  hardLimit: number;
  compactionTrigger: number;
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

export interface MarkdownViewState {
  title: string;
  subtitle?: string;
  path?: string;
  download?: { readonly blob: Blob; readonly filename: string };
  content: string;
}

export type CachedSessionState = SessionScoped & { sessionView: SessionViewState };

/** The chat-scoped peek on one turn's work: the steps and helpers of that turn. */
export interface WorkPeekState {
  readonly sessionId: string;
  /** A run of the request the peek was opened in. */
  readonly turnId: string;
  /** The reply the peek was opened from: it then covers the work since the reply before it.
   *  Absent when it was opened from the live line: it covers the whole request. */
  readonly replyId?: string | undefined;
}

export interface AgentChatPeekState {
  readonly runId?: string;
  readonly returnTo?: AgentChatPeekState;
  readonly sessionId: string;
  readonly anchorMessageId: string | null;
}

interface ChildChatDraftBase {
  readonly sourceSessionId: string;
  readonly requestId: string;
  readonly sessionId?: string;
}

export type ChildChatDraftState =
  | (ChildChatDraftBase & { readonly phase: "closing" })
  | (ChildChatDraftBase & { readonly phase: "open"; readonly sessionId: string })
  | (ChildChatDraftBase & { readonly phase: "editing"; readonly text: string })
  | (ChildChatDraftBase & {
      readonly phase: "sending";
      readonly text: string;
      readonly clientId: string;
      readonly submittedText: string;
      readonly approvalMode: ChatApprovalMode;
    })
  | (ChildChatDraftBase & {
      readonly phase: "retry";
      readonly text: string;
      readonly clientId: string;
      readonly submittedText: string;
      readonly approvalMode: ChatApprovalMode;
    });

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
  sessionCache: Map<string, CachedSessionState>;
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
  acceptedRunObservation:
    | {
        readonly sessionId: string;
        readonly runId: string;
        readonly sequence: number;
      }
    | undefined;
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
      runId?: string | null;
      turnId?: string | null;
      sessionId: string;
      status?: string | null;
    }[]
  ) => void;
  setCurrentSession: (sessionId: string | null) => void;
  beginNewChatDraft: (spaceId: string | null) => void;
  setHistory: (messages: UiMessage[], page?: HistoryPage) => void;
  prependHistory: (messages: UiMessage[], page?: HistoryPage) => void;
  appendHistoryPage: (
    messages: UiMessage[],
    page?: HistoryPage,
    activeActivityId?: string | null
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
  accumulateUsage: (usage: {
    prompt: number;
    completion: number;
    total?: number;
    cache_read?: number;
    cache_write?: number;
    cost: number;
    exclusive_cost?: number;
    contextInputTokens?: number | null | undefined;
    messageCount?: number | undefined;
  }) => void;
  updateLiveUsage: (usage: {
    prompt: number;
    completion: number;
    total?: number;
    cache_read?: number;
    cache_write?: number;
    cost?: number | undefined;
    contextInputTokens?: number | null | undefined;
    messageCount?: number | undefined;
    scope?: "run" | "tool" | undefined;
  }) => void;
  hydrateUsageSnapshot: (snapshot: {
    contextInputTokens: number;
    messageCount: number | null;
    contextBudget?: SessionContextBudget | null;
  }) => void;
  openPanel: (open: WorkspaceOpen) => void;
  closePanel: (panel: WorkspacePanel) => void;
  clearPanelTarget: (panel: RoutePanel) => void;
  setPanelCurrent: (panel: CurrentPanel, current: string | null) => void;
  setActiveActivityId: (id: string | null) => void;
  appendActivityItem: (activityId: string, item: ActivityItem) => void;
  mergeActivityItem: (itemId: string, patch: ActivityItemPatch) => boolean;
  finalizeActivity: (
    activityId: string,
    label?: ActivityLabel,
    options?: { readonly interrupted?: boolean }
  ) => void;
  addPendingApproval: (approval: ApprovalState, options?: { readonly replay?: boolean }) => void;
  resolvePendingApproval: (address: ApprovalAddress) => void;
  addPendingConnection: (
    connection: PendingConnection,
    options?: { readonly replay?: boolean }
  ) => void;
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
  setQueuedMessageStatus: (clientId: string, status: QueuedMessageStatus) => void;
  removeQueuedMessage: (clientId: string) => void;
  addPendingSteer: (pendingSteer: PendingSteer) => boolean;
  removePendingSteer: (input: { sessionId: string; clientId: string }) => void;
  setAgentSessions: (sessions: SessionListItem[]) => void;
  upsertBackgroundAgent: (
    agent: Omit<BackgroundAgent, "createdAt"> & { createdAt?: number }
  ) => void;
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
