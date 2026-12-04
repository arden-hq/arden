import { SPACE_ASK, spaceState, isSystemRun } from "@arden-hq/protocol/views";
import { activeRunId, runIsActive, SESSION_RUN, spaceIdOf } from "@arden-hq/protocol/sessions";
import { after, type Cancel } from "@/lib/dom/schedule";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import type { SpaceSummary } from "@/api/spaces";
import type { SessionListItem } from "@/api/types";
import {
  BEAT_S,
  spaceMarkState,
  type SpaceMarkBeat,
  type SpaceMarkState,
  SPACE_MARK_STATE
} from "@/components/domain/space-mark/causticRenderer";
import { isConversationSession } from "@/domain/chat/sessionPresentation";
import { approvalsOf } from "@/features/inbox";
import { useRailAsks, type RailAsk } from "@/hooks/useRailAsks";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { useStore } from "@/stores";
import {
  selectUnreadSessionIds,
  selectViewedSessionId,
  selectWorkingChatIds,
  sessionById
} from "@/stores/session-sets";
import { useOnMount } from "@/lib/react/useOnMount";

type RunEndBeat = SpaceMarkBeat | "none";

export interface SpaceItem {
  readonly space: SpaceSummary;
  readonly ask: string | undefined;
  readonly workingSessionId: string | null;
  readonly workingRunId: string | null;
  readonly state: SpaceMarkState;
  readonly active: boolean;
  readonly unread: boolean;
}

const NO_ASKS: readonly RailAsk[] = [];
type InboxApprovalItem = ReturnType<typeof approvalsOf>[number];
const NO_APPROVALS: readonly InboxApprovalItem[] = [];
const NO_BEATS: ReadonlyMap<string, SpaceMarkBeat> = new Map();
const SPACE_BEAT_MS = BEAT_S * 1000;
const RUN_END_WAIT_MS = 5000;

function waitingSessionIds(
  sessions: readonly SessionListItem[],
  asks: readonly RailAsk[],
  approvals: readonly InboxApprovalItem[],
  foregroundApprovals: readonly { readonly sessionId: string | null }[]
): ReadonlySet<string> {
  const waiting = new Set<string>();
  for (const row of sessions)
    if ((row.pending_approvals_count ?? 0) > 0 || (row.pending_connections_count ?? 0) > 0)
      waiting.add(row.session_id);
  for (const { question } of asks) {
    waiting.add(question.session_id);
    waiting.add(question.destination_session_id);
  }
  for (const approval of approvals) {
    waiting.add(approval.session_id);
    if (approval.destination_session_id) waiting.add(approval.destination_session_id);
  }
  for (const { sessionId } of foregroundApprovals) if (sessionId) waiting.add(sessionId);
  return waiting;
}

function beatOf(row: SessionListItem | undefined): RunEndBeat | undefined {
  if (row === undefined || row.run.kind === SESSION_RUN.none) return "none";
  switch (row.run.status) {
    case "completed":
      return "finished";
    case "error":
      return "failed";
    case "pending":
    case "running":
      return undefined;
    case "interrupted":
    case "cancelled":
      return "none";
  }
}

export const SpaceItems = createContext<readonly SpaceItem[] | undefined>(undefined);

export function useSpaceItems(): readonly SpaceItem[] {
  const items = useContext(SpaceItems);
  if (items === undefined) throw new Error("useSpaceItems must be used under SpaceItems");
  return items;
}

export function useSpaces(): readonly SpaceItem[] {
  const currentSessionId = useStore((s) => selectViewedSessionId(s));
  const pendingSessionId = useStore((s) => s.pendingSessionId);
  const foregroundSessionId = useStore((s) => s.currentSessionId);
  const foregroundRunId = useStore((s) => (s.running || s.compacting ? s.currentRunId : null));
  const foregroundBusy = useStore((s) => s.running || s.compacting);
  const openSpaceKey = useStore((s) => s.spaces.openSpaceKey);
  const atPanel = useStore((s) => s.workspace?.panel != null);
  const sessions = useStore((s) => s.sessions);
  const overview = useStore((s) => s.spaces.overview);
  const chatWorkingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);
  const asks = useRailAsks();
  const inbox = useStore((s) => s.inbox.view);
  const approvals = useMemo(() => (inbox ? approvalsOf(inbox) : NO_APPROVALS), [inbox]);
  const foregroundApprovals = useStore((s) => s.pendingApprovals);
  const [beats, setBeats] = useState<ReadonlyMap<string, SpaceMarkBeat>>(NO_BEATS);
  const built = useMemo(() => {
    const index = indexSpaceSessions(sessions, chatWorkingIds, unreadIds);
    const current = sessionById(sessions, currentSessionId);
    const runningSession = sessionById(sessions, foregroundSessionId);
    const rosterRunId = runningSession === undefined ? null : activeRunId(runningSession.run);
    const visibleRunId = foregroundBusy ? foregroundRunId : rosterRunId;
    const foregroundSpace =
      runningSession &&
      !isSystemRun(runningSession.presentation) &&
      (foregroundBusy || chatWorkingIds.has(runningSession.session_id))
        ? (spaceIdOf(runningSession.space) ?? undefined)
        : undefined;
    const currentSpaceId = current === undefined ? null : spaceIdOf(current.space);
    const resolvedSpace =
      current !== undefined ? (currentSpaceId ?? undefined) : (openSpaceKey ?? undefined);
    const openKey = atPanel && pendingSessionId === null ? undefined : resolvedSpace;
    const waiting = waitingSessionIds(sessions, asks.all, approvals, foregroundApprovals);
    const blockedSpaces = new Set<string>();
    for (const row of sessions) {
      const rowSpaceId = spaceIdOf(row.space);
      if (
        rowSpaceId !== null &&
        chatWorkingIds.has(row.session_id) &&
        !isSystemRun(row.presentation) &&
        waiting.has(row.session_id)
      )
        blockedSpaces.add(rowSpaceId);
    }
    if (foregroundSpace && foregroundSessionId && waiting.has(foregroundSessionId))
      blockedSpaces.add(foregroundSpace);
    return (overview?.spaces ?? []).map((space) => {
      const activity = index.get(space.key);
      const chat = activity?.workingChat;
      const foreground = foregroundSpace === space.key;
      const listedRunId = chat === undefined ? null : activeRunId(chat.run);
      const { tone, ask } = spaceState({
        working: foreground || activity?.working === true,
        asks: (asks.bySpace.get(space.key) ?? NO_ASKS).map((entry) => inlineLabel(entry.text))
      });
      return {
        space,
        ask: ask.kind === SPACE_ASK.waiting ? ask.text : undefined,
        workingSessionId: foreground ? foregroundSessionId : (chat?.session_id ?? null),
        workingRunId: foreground ? visibleRunId : listedRunId,
        state: spaceMarkState({
          working: tone === "working",
          blocked: blockedSpaces.has(space.key),
          asking: tone === "asks",
          beat: beats.get(space.key)
        }),
        active: openKey === space.key,
        unread: activity?.unread === true
      };
    });
  }, [
    approvals,
    asks,
    atPanel,
    beats,
    foregroundApprovals,
    chatWorkingIds,
    currentSessionId,
    pendingSessionId,
    openSpaceKey,
    overview,
    foregroundBusy,
    foregroundRunId,
    foregroundSessionId,
    sessions,
    unreadIds
  ]);
  const [shown, setShown] = useState<readonly SpaceItem[]>(built);
  const next = reuseSpaceItems(shown, built);
  if (next !== shown) setShown(next);
  useRunEndBeats(next, sessions, setBeats);
  return next;
}

function useRunEndBeats(
  items: readonly SpaceItem[],
  sessions: readonly SessionListItem[],
  setBeats: (
    update: (current: ReadonlyMap<string, SpaceMarkBeat>) => ReadonlyMap<string, SpaceMarkBeat>
  ) => void
): void {
  const runs = useRef(new Map<string, { sessionId: string; stoppedAt: number }>());
  const timers = useRef(new Map<string, Cancel>());
  useMirror(
    items,
    (current) => {
      const now = Date.now();
      const ended: [string, SpaceMarkBeat][] = [];
      for (const item of current) {
        const key = item.space.key;
        if (item.state === SPACE_MARK_STATE.working || item.state === SPACE_MARK_STATE.blocked) {
          if (item.workingSessionId)
            runs.current.set(key, { sessionId: item.workingSessionId, stoppedAt: 0 });
          continue;
        }
        const run = runs.current.get(key);
        if (!run) continue;
        if (run.stoppedAt === 0) run.stoppedAt = now;
        const beat = beatOf(sessionById(sessions, run.sessionId));
        if (beat === undefined && now - run.stoppedAt < RUN_END_WAIT_MS) continue;
        runs.current.delete(key);
        if (beat !== undefined && beat !== "none") ended.push([key, beat]);
      }
      if (ended.length === 0) return;
      setBeats((current) => new Map([...current, ...ended]));
      for (const [key] of ended) {
        timers.current.get(key)?.();
        timers.current.set(
          key,
          after(SPACE_BEAT_MS, () => {
            timers.current.delete(key);
            setBeats((current) => {
              const next = new Map(current);
              next.delete(key);
              return next;
            });
          })
        );
      }
    },
    { restartOn: [sessions, setBeats] }
  );
  useOnMount(() => {
    const pending = timers.current;
    return () => {
      for (const cancel of pending.values()) cancel();
    };
  });
}

function reuseSpaceItems(
  previous: readonly SpaceItem[],
  next: readonly SpaceItem[]
): readonly SpaceItem[] {
  const before = new Map(previous.map((item) => [item.space.key, item]));
  const items = next.map((item) => {
    const old = before.get(item.space.key);
    return old !== undefined && sameSpaceItem(old, item) ? old : item;
  });
  return items.length === previous.length && items.every((item, index) => item === previous[index])
    ? previous
    : items;
}

function sameSpaceItem(a: SpaceItem, b: SpaceItem): boolean {
  return (
    a.space === b.space &&
    a.state === b.state &&
    a.active === b.active &&
    a.ask === b.ask &&
    a.unread === b.unread &&
    a.workingSessionId === b.workingSessionId &&
    a.workingRunId === b.workingRunId
  );
}

interface SpaceSessions {
  readonly rows: SessionListItem[];
  working: boolean;
  workingChat?: SessionListItem;
  unread: boolean;
  lastActivity: string;
}

function indexSpaceSessions(
  sessions: readonly SessionListItem[],
  workingIds: ReadonlySet<string>,
  unreadIds: ReadonlySet<string>
): ReadonlyMap<string, SpaceSessions> {
  const index = new Map<string, SpaceSessions>();
  for (const row of sessions) {
    const spaceId = spaceIdOf(row.space);
    if (spaceId === null) continue;
    let space = index.get(spaceId);
    if (!space) {
      space = { rows: [], working: false, unread: false, lastActivity: "" };
      index.set(spaceId, space);
    }
    if (workingIds.has(row.session_id) && !isSystemRun(row.presentation)) {
      space.working = true;
      if (preferWorkingChat(row, space.workingChat)) space.workingChat = row;
    }
    if (!isConversationSession(row)) continue;
    space.rows.push(row);
    space.unread ||= unreadIds.has(row.session_id);
    if (row.last_activity > space.lastActivity) space.lastActivity = row.last_activity;
  }
  return index;
}

function preferWorkingChat(row: SessionListItem, previous: SessionListItem | undefined): boolean {
  if (previous === undefined) return true;
  const hasRun = runIsActive(row.run);
  const previousHasRun = runIsActive(previous.run);
  if (hasRun !== previousHasRun) return hasRun;
  if (row.last_activity !== previous.last_activity)
    return row.last_activity > previous.last_activity;
  return row.session_id > previous.session_id;
}
