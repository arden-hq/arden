import { UI_ROLE } from "@/stores/message-types";
import type { ActivityMessage, UiMessage } from "@/stores/message-types";
import type { CachedSessionState } from "@/stores/peek-types";
import type { SessionUsage, UsageSnapshot } from "@/stores/usage-types";
import type { State } from "@/stores/types";
import { createInitialSessionViewState } from "@/stores/session-view";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { emptyLocalTranscript } from "@/stores/local-transcript";
import { selectIsSessionRunning } from "@/stores/run-lifecycle";

export const initialUsage: SessionUsage = {
  contextInputTokens: 0,
  contextCachedTokens: null,
  observedPromptTokens: 0,
  observedCompletionTokens: 0,
  observedCacheReadTokens: 0,
  observedCacheWriteTokens: 0,
  totalTokens: 0,
  totalCost: 0,
  messageCount: null,
  contextBudget: null
};

export function reduceUsageSnapshot(usage: SessionUsage, snapshot: UsageSnapshot): SessionUsage {
  return {
    ...usage,
    contextInputTokens: snapshot.contextInputTokens,
    contextCachedTokens:
      snapshot.contextInputTokens === usage.contextInputTokens ? usage.contextCachedTokens : null,
    messageCount: snapshot.messageCount,
    contextBudget: snapshot.contextBudget
  };
}

const SESSION_SCOPED_KEYS = [
  "messages",
  "order",
  "localTranscript",
  "running",
  "blockingWork",
  "currentRunId",
  "currentTurnId",
  "usage",
  "editingId",
  "activeActivityId",
  "compacting",
  "pendingApprovals",
  "pendingConnections",
  "focusedApproval",
  "queuedMessages",
  "stoppingRunId"
] as const satisfies readonly (keyof State)[];

type SessionScopedKey = (typeof SESSION_SCOPED_KEYS)[number];

export type SessionScoped = Pick<State, SessionScopedKey>;

export function pickSessionScoped(source: SessionScoped): SessionScoped {
  const picked: Partial<SessionScoped> = {};
  for (const key of SESSION_SCOPED_KEYS) copyScoped(picked, source, key);
  return picked as SessionScoped;
}

function copyScoped<K extends SessionScopedKey>(
  target: Partial<SessionScoped>,
  source: SessionScoped,
  key: K
): void {
  target[key] = source[key];
}

const SESSION_CACHE_LIMIT = 12;

export function putSessionCache(
  cache: Map<string, CachedSessionState>,
  sessionId: string,
  view: CachedSessionState,
  state: Pick<State, "currentSessionId" | "running" | "activeRunSessionIds">,
  keep: ReadonlyArray<string | null> = []
): void {
  cache.delete(sessionId);
  cache.set(sessionId, view);
  let excess = cache.size - SESSION_CACHE_LIMIT;
  if (excess <= 0) return;
  for (const [id, entry] of cache) {
    if (excess <= 0) return;
    if (id === sessionId || keep.includes(id)) continue;
    if (selectIsSessionRunning(state, id)) continue;
    if (!evictable(entry)) continue;
    cache.delete(id);
    excess -= 1;
  }
}

function evictable(entry: CachedSessionState): boolean {
  return (
    !entry.blockingWork &&
    entry.editingId === null &&
    entry.stoppingRunId === null &&
    entry.queuedMessages.length === 0
  );
}

export function blankSessionView(): CachedSessionState {
  const blank: { [K in SessionScopedKey]: State[K] } = {
    messages: new Map(),
    order: [],
    localTranscript: emptyLocalTranscript(),
    running: false,
    blockingWork: false,
    currentRunId: null,
    currentTurnId: null,
    usage: initialUsage,
    editingId: null,
    activeActivityId: null,
    compacting: false,
    pendingApprovals: [],
    pendingConnections: [],
    focusedApproval: null,
    queuedMessages: [],
    stoppingRunId: null
  };
  return { ...blank, sessionView: createInitialSessionViewState() };
}

export function snapshotSession(s: State): CachedSessionState {
  const transcript = normalizeActivityGroups(s.messages, s.order, s.activeActivityId);
  return {
    ...pickSessionScoped(s),
    sessionView: s.sessionView,
    messages: transcript.messages,
    order: transcript.order,
    activeActivityId: transcript.activeActivityId,
    compacting: false
  };
}

export function normalizeCachedSessionState(view: CachedSessionState): CachedSessionState {
  const transcript = normalizeActivityGroups(view.messages, view.order, view.activeActivityId);
  return {
    ...view,
    messages: suppressEntryMotion(transcript.messages),
    order: transcript.order,
    activeActivityId: transcript.activeActivityId,
    compacting: false
  };
}

function suppressEntryMotion(messages: Map<string, UiMessage>): Map<string, UiMessage> {
  const next = new Map<string, UiMessage>();
  for (const [id, message] of messages) {
    next.set(id, { ...message, suppressEntryMotion: true });
  }
  return next;
}

export function normalizeActivityGroups(
  sourceMessages: Map<string, UiMessage>,
  sourceOrder: string[],
  activeActivityId: string | null
): { messages: Map<string, UiMessage>; order: string[]; activeActivityId: string | null } {
  const messages = new Map<string, UiMessage>();
  const order: string[] = [];
  const activityRedirects = new Map<string, string>();
  let openActivityId: string | null = null;

  for (const id of sourceOrder) {
    const message = sourceMessages.get(id);
    if (!message) continue;

    if (message.role === UI_ROLE.activity) {
      if (messages.has(id)) continue;
      if (openActivityId) {
        mergeActivity(messages, openActivityId, message);
        activityRedirects.set(id, openActivityId);
        continue;
      }
      openActivityId = id;
    } else if (isVisibleActivityBoundary(message)) {
      openActivityId = null;
    }

    if (messages.has(id)) continue;
    messages.set(id, message);
    order.push(id);
  }

  return {
    messages,
    order,
    activeActivityId: activeActivityId
      ? (activityRedirects.get(activeActivityId) ?? activeActivityId)
      : null
  };
}

function mergeActivity(
  messages: Map<string, UiMessage>,
  targetId: string,
  source: ActivityMessage
): void {
  const target = messages.get(targetId);
  if (target?.role !== UI_ROLE.activity) return;
  const done = target.activity.done && source.activity.done;
  const items = target.activity.items.slice();
  const indexById = new Map(items.map((item, index) => [item.id, index] as const));
  for (const item of source.activity.items) {
    const at = indexById.get(item.id);
    if (at === undefined) {
      indexById.set(item.id, items.length);
      items.push(item);
      continue;
    }
    const kept = items[at];
    if (kept === undefined) continue;
    const filler = Object.fromEntries(
      Object.entries(item).filter(
        ([key, value]) => value !== undefined && kept[key as keyof typeof kept] === undefined
      )
    );
    const sourceRefs = mergeSourceRefs(kept.sourceRefs, item.sourceRefs);
    items[at] = { ...kept, ...filler, sourceRefs };
  }
  messages.set(targetId, {
    ...target,
    activity: {
      items,
      done,
      label: done ? source.activity.label : "Calling"
    }
  });
}

function isVisibleActivityBoundary(message: UiMessage): boolean {
  return !isActivityContinuationMessage(message);
}

export function clearCachedStoppingRun(
  s: State,
  sessionId: string | null,
  runId: string
): Pick<State, "sessionCache"> | {} {
  if (!sessionId) return {};
  const cached = s.sessionCache.get(sessionId);
  if (!cached || cached.stoppingRunId !== runId) return {};
  const sessionCache = new Map(s.sessionCache);
  sessionCache.set(sessionId, { ...cached, stoppingRunId: null });
  return { sessionCache };
}
