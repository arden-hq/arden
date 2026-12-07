import {
  SESSION_LIST_FILTER,
  SESSION_PARENT,
  type SessionListCursor
} from "@arden-hq/protocol/sessions";
import {
  listSessionsPageApi,
  splitSessionCollections,
  SESSION_FIRST_PAGE_SIZE,
  SESSION_PAGE_SIZE
} from "@/api/sessions";
import { nextCursorOf, type SessionPage, type SessionQuery } from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { getState } from "@/stores";
import { archivedSessionsRemote } from "@/stores/server-lists";
import { visitedSessionIds } from "@/lib/navigation/appHistory";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import {
  applyLiveSessionActivity,
  backgroundAgentFromSession
} from "@/stores/background-agent-domain";
import { isPrimarySessionSuppressed } from "@/stores/suppressed-sessions";
import { selectSessionSpaceKey } from "@/stores/session-space";

let sessionCollectionsRequestEpoch = 0;

let pinnedAgentRows: SessionListItem[] = [];

let primaryRefreshGeneration = 0;

const pendingSessionRefLookups = new Map<string, Promise<SessionListItem | null>>();

let rosterGeneration = 0;

let rosterParentId: string | null | undefined;

let rosterBase: SessionListItem[] = [];

let fullRosterReads = 0;

let publishedRoster: SessionListItem[] = [];

export function invalidateSessionCollectionsRefreshes(): void {
  sessionCollectionsRequestEpoch += 1;
}

export function upsertAgentSessionRow(session: SessionListItem): void {
  const hydrated = applyLiveSessionActivity(session);
  const agent = backgroundAgentFromSession(hydrated);
  if (!agent) return;
  rosterBase = mergeSessionRows(rosterBase, [hydrated]);
  getState().upsertBackgroundAgent(agent);
}

function mergeSessionRows(
  ...groups: ReadonlyArray<ReadonlyArray<SessionListItem>>
): SessionListItem[] {
  const byId = new Map<string, SessionListItem>();
  for (const group of groups) {
    for (const session of group) byId.set(session.session_id, session);
  }
  return [...byId.values()].sort((left, right) => {
    const time = right.last_activity.localeCompare(left.last_activity);
    return time !== 0 ? time : right.session_id.localeCompare(left.session_id);
  });
}

function publishSessionRows(rows: SessionListItem[]): void {
  getState().setSessions(
    rows.filter((row) => !isPrimarySessionSuppressed(row.session_id)).map(applyLiveSessionActivity)
  );
}

function reconcilePrimarySnapshot(
  serverRows: SessionListItem[],
  baselineRows: SessionListItem[]
): SessionListItem[] {
  const baselineById = new Map(baselineRows.map((row) => [row.session_id, row]));
  const currentRows = getState().sessions;
  const currentIds = new Set(currentRows.map((row) => row.session_id));
  const removedIds = new Set(
    baselineRows.filter((row) => !currentIds.has(row.session_id)).map((row) => row.session_id)
  );
  const localRows = currentRows.filter((row) => baselineById.get(row.session_id) !== row);
  return mergeSessionRows(
    serverRows.filter((row) => !removedIds.has(row.session_id)),
    localRows
  );
}

function publishAgentRoster(rows: SessionListItem[]): void {
  getState().setAgentSessions(rows.map(applyLiveSessionActivity));
}

async function pageAll(options: Omit<SessionQuery, "cursor">): Promise<SessionListItem[]> {
  const rows: SessionListItem[] = [];
  const seen = new Set<string>();
  let cursor: SessionListCursor | null = null;
  for (;;) {
    const result: SessionPage = await listSessionsPageApi({
      ...options,
      ...(cursor === null ? {} : { cursor })
    });
    rows.push(...result.sessions);
    const next = nextCursorOf(result.next);
    if (next === null) return rows;
    const key = `${next.at}:${next.session_id}`;
    if (seen.has(key)) {
      throw new Error(`Session listing repeated cursor ${key}`);
    }
    seen.add(key);
    cursor = next;
  }
}

export function resolveSessionRef(sessionRef: string): Promise<SessionListItem | null> {
  const pending = pendingSessionRefLookups.get(sessionRef);
  if (pending !== undefined) return pending;

  const lookup = findSessionRef(sessionRef)
    .then((session) => {
      if (session === null) return null;
      const hydrated = applyLiveSessionActivity(session);
      const agent = backgroundAgentFromSession(hydrated);
      if (agent === null) {
        publishSessionRows(mergeSessionRows(getState().sessions, [hydrated]));
      } else {
        getState().upsertBackgroundAgent(agent);
      }
      return hydrated;
    })
    .finally(() => pendingSessionRefLookups.delete(sessionRef));
  pendingSessionRefLookups.set(sessionRef, lookup);
  return lookup;
}

async function findSessionRef(sessionRef: string): Promise<SessionListItem | null> {
  const page = await listSessionsPageApi({
    scope: "all",
    filter: { kind: SESSION_LIST_FILTER.ref, session_ref: sessionRef },
    limit: 1
  });
  if (page.sessions[0] !== undefined) return page.sessions[0];
  const byId = await listSessionsPageApi({
    scope: "all",
    filter: { kind: SESSION_LIST_FILTER.sessions, session_ids: [sessionRef] },
    limit: 1
  });
  return byId.sessions[0] ?? null;
}

export async function resolveSessionId(sessionId: string): Promise<SessionListItem | null> {
  const page = await listSessionsPageApi({
    scope: "all",
    filter: { kind: SESSION_LIST_FILTER.sessions, session_ids: [sessionId] },
    limit: 1
  });
  const raw = page.sessions[0] ?? null;
  const session = raw === null ? null : applyLiveSessionActivity(raw);
  if (session) {
    const agent = backgroundAgentFromSession(session);
    if (agent) getState().upsertBackgroundAgent(agent);
    else publishSessionRows(mergeSessionRows(getState().sessions, [session]));
  }
  return session;
}

export class SessionUnavailableError extends Error {
  constructor() {
    super("That chat is no longer available.");
    this.name = "SessionUnavailableError";
  }
}

export async function holdSessionRow(sessionId: string): Promise<void> {
  if (selectSessionSpaceKey(getState(), sessionId) !== undefined) return;
  await resolveSessionId(sessionId);
  if (selectSessionSpaceKey(getState(), sessionId) === undefined)
    throw new SessionUnavailableError();
}

type RosterScope = "full" | "parent";
const ROSTER_WAIT = "wait";

export async function hydrateAgentRoster({
  scope: requested = "full"
}: { scope?: RosterScope } = {}): Promise<void> {
  const scope =
    requested === "parent" && rosterParentId !== undefined && fullRosterReads === 0
      ? "parent"
      : "full";
  const currentSessionId = getState().currentSessionId;
  if (scope === "parent" && rosterParentId === currentSessionId) return;
  if (scope === "full") fullRosterReads += 1;
  try {
    await readAgentRoster(scope, currentSessionId);
  } finally {
    if (scope === "full") fullRosterReads -= 1;
  }
}

async function readAgentRoster(scope: RosterScope, currentSessionId: string | null): Promise<void> {
  const generation = ++rosterGeneration;
  const collections = sessionCollectionsRequestEpoch;
  const baseRead =
    scope === "parent"
      ? Promise.resolve(rosterBase)
      : Promise.all([
          listSessionsPageApi({ scope: "agent", limit: SESSION_FIRST_PAGE_SIZE, sort: "activity" }),
          pageAll({ scope: "agent", live: true, limit: SESSION_PAGE_SIZE, sort: "activity" })
        ]).then(([recent, live]) => mergeSessionRows(recent.sessions, live));
  void baseRead.catch(() => undefined);
  const [current, children] = await Promise.all([
    currentSessionId === null
      ? Promise.resolve(null)
      : listSessionsPageApi({
          scope: "all",
          filter: { kind: SESSION_LIST_FILTER.sessions, session_ids: [currentSessionId] },
          limit: 1
        }).then((page) => page.sessions[0] ?? null),
    currentSessionId === null
      ? Promise.resolve([])
      : pageAll({
          scope: "agent",
          filter: { kind: SESSION_LIST_FILTER.children, parent_session_ids: [currentSessionId] },
          limit: SESSION_PAGE_SIZE,
          sort: "activity"
        })
  ]);
  if (generation !== rosterGeneration || collections !== sessionCollectionsRequestEpoch) return;
  const visitedIds = new Set(visitedSessionIds());
  const historyAgentIds = [
    ...new Set([
      ...(current?.parent.kind === SESSION_PARENT.none || current === null
        ? []
        : [current.parent.session_id]),
      ...(scope === "full" ? visitedIds : [])
    ])
  ].filter((id) => id !== currentSessionId);
  const [base, visited] = await Promise.all([
    baseRead,
    historyAgentIds.length === 0
      ? Promise.resolve({ sessions: [] })
      : listSessionsPageApi({
          scope: "agent",
          filter: {
            kind: SESSION_LIST_FILTER.sessions,
            session_ids: historyAgentIds.slice(0, 100)
          },
          limit: 100
        })
  ]);
  if (generation !== rosterGeneration) return;
  if (collections !== sessionCollectionsRequestEpoch) return;
  if (getState().currentSessionId !== currentSessionId) return;
  rosterBase = base;
  rosterParentId = currentSessionId;
  const roster = mergeSessionRows(
    base,
    scope === "parent" ? publishedRoster.filter((row) => visitedIds.has(row.session_id)) : [],
    pinnedAgentRows,
    children,
    visited.sessions,
    current !== null && isAgentSession(current) ? [current] : []
  );
  publishedRoster = roster;
  publishAgentRoster(roster);
}

export async function refreshSessions({
  agentRoster = "wait"
}: { readonly agentRoster?: "background" | "wait" } = {}): Promise<void> {
  sessionCollectionsRequestEpoch += 1;
  const generation = ++primaryRefreshGeneration;
  const baselineRows = getState().sessions;
  const ids = [
    ...new Set([...baselineRows.map((row) => row.session_id), ...getState().prefs.pinnedSessionIds])
  ];
  const chunks: string[][] = [];
  for (let offset = 0; offset < ids.length; offset += 100)
    chunks.push(ids.slice(offset, offset + 100));
  const [activity, ...loaded] = await Promise.all([
    listSessionsPageApi({ scope: "primary", limit: SESSION_FIRST_PAGE_SIZE, sort: "activity" }),
    ...chunks.map((sessionIds) =>
      listSessionsPageApi({
        scope: "all",
        limit: sessionIds.length,
        filter: { kind: SESSION_LIST_FILTER.sessions, session_ids: sessionIds }
      })
    )
  ]);
  if (generation !== primaryRefreshGeneration) return;
  const collections = splitSessionCollections(loaded.flatMap((page) => page.sessions));
  publishSessionRows(
    reconcilePrimarySnapshot(mergeSessionRows(activity.sessions, collections.primary), baselineRows)
  );
  pinnedAgentRows = collections.agents;
  const rosterHydration = hydrateAgentRoster();
  if (agentRoster === ROSTER_WAIT) await rosterHydration;
  else void rosterHydration.catch(() => undefined);
}

export async function reloadSessionLists(): Promise<void> {
  await Promise.all([refreshSessions(), archivedSessionsRemote.refresh()]);
}
