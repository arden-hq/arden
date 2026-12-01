import {
  CHAT_SEARCH_MATCH,
  FIRST_LINE,
  spaceIdOf,
  type ArchivedSession,
  type ChatSearchChat
} from "@arden-hq/protocol/sessions";
import { SPACE_STATE } from "@arden-hq/protocol/spaces";
import { countOf } from "@arden-hq/std/count";
import { clipLine } from "@arden-hq/std/text";
import { dayWordsInSentence, formatDayWord } from "@arden-hq/std/time";
import type { Space } from "@/api/types";
import { wikiExcerptText, wikiMomentAt, type WikiPageSummary } from "@/api/wiki";
import { archivedChatName } from "@/domain/chat/sessionPresentation";

export const ARCHIVE_KIND = {
  all: "all",
  chats: "chats",
  spaces: "spaces",
  memory: "memory"
} as const;
export type ArchiveKindFilter = (typeof ARCHIVE_KIND)[keyof typeof ARCHIVE_KIND];

export const ARCHIVE_SORT = {
  newest: "newest",
  oldest: "oldest",
  messages: "messages"
} as const;
export type ArchiveSort = (typeof ARCHIVE_SORT)[keyof typeof ARCHIVE_SORT];

export const ARCHIVE_CLEANUP_PRESET = {
  empty: "empty",
  older30d: "older30d",
  allChats: "allChats"
} as const;
export type ArchiveCleanupPreset =
  (typeof ARCHIVE_CLEANUP_PRESET)[keyof typeof ARCHIVE_CLEANUP_PRESET];

export type ArchivePreviewTarget =
  | { readonly kind: "chat"; readonly session: ArchivedSession }
  | { readonly kind: "space"; readonly space: Space }
  | { readonly kind: "memory"; readonly page: WikiPageSummary };

export interface ArchiveFilterState {
  readonly kind: ArchiveKindFilter;
  readonly onlyEmpty: boolean;
  readonly onlyOld: boolean;
  readonly spaceId: string;
  readonly sort: ArchiveSort;
}

export const INITIAL_ARCHIVE_FILTER: ArchiveFilterState = {
  kind: ARCHIVE_KIND.all,
  onlyEmpty: false,
  onlyOld: false,
  spaceId: "all",
  sort: ARCHIVE_SORT.newest
};

const ARCHIVE_OLD_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_SNIPPET_CHARS = 88;

function trimSnippet(text: string): string {
  return clipLine(text, MAX_SNIPPET_CHARS);
}

type SearchSnippet = {
  readonly text: string;
  readonly ranges: ReadonlyArray<readonly [number, number]>;
};

export interface ArchiveRowItem {
  readonly id: string;
  readonly name: string;
  readonly nameRanges?: ReadonlyArray<readonly [number, number]> | undefined;
  readonly tag?: string | undefined;
  readonly tagMono?: boolean | undefined;
  readonly line: string;
  readonly messageMatch?: SearchSnippet | undefined;
  readonly preview: ArchivePreviewTarget;
}

export function archivedWhen(iso: string | null, now = Date.now()): string {
  if (iso === null) return "";
  const at = new Date(iso).getTime();
  return Number.isNaN(at) ? "" : dayWordsInSentence(formatDayWord(Math.min(at, now), now));
}

function isOlderThanDays(iso: string | null, days: number, now = Date.now()): boolean {
  if (iso === null) return false;
  const at = new Date(iso).getTime();
  return !Number.isNaN(at) && now - at >= days * DAY_MS;
}

export function spaceNameMap(
  activeSpaces: Readonly<Record<string, Space>>,
  archivedSpaces: ReadonlyArray<Space>
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const space of Object.values(activeSpaces)) map.set(space.space_id, space.name);
  for (const space of archivedSpaces) {
    if (!map.has(space.space_id)) map.set(space.space_id, space.name);
  }
  return map;
}

export function spaceOptionsForChats(
  chats: ReadonlyArray<ArchivedSession>,
  names: ReadonlyMap<string, string>
): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const ids = new Set<string>();
  let hasLoose = false;
  for (const chat of chats) {
    const sid = spaceIdOf(chat.space);
    if (sid === null) hasLoose = true;
    else ids.add(sid);
  }
  const named = [...ids]
    .map((id) => ({ value: id, label: names.get(id) ?? "Archived Space" }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [
    { value: "all", label: "All Spaces" },
    ...named,
    ...(hasLoose && named.length > 0 ? [{ value: "none", label: "No Space" }] : [])
  ];
}

export function cleanupChatIds(
  chats: ReadonlyArray<ArchivedSession>,
  preset: ArchiveCleanupPreset,
  now = Date.now()
): string[] {
  switch (preset) {
    case ARCHIVE_CLEANUP_PRESET.empty:
      return chats.filter((s) => s.message_count === 0).map((s) => s.session_id);
    case ARCHIVE_CLEANUP_PRESET.older30d:
      return chats
        .filter((s) => isOlderThanDays(s.archived_at, ARCHIVE_OLD_DAYS, now))
        .map((s) => s.session_id);
    case ARCHIVE_CLEANUP_PRESET.allChats:
      return chats.map((s) => s.session_id);
  }
}

function chatLeadLine(
  messageMatch: SearchSnippet | undefined,
  messageCount: number,
  snippet: string | null
): string | null {
  if (messageMatch !== undefined) return "Match in a message";
  if (messageCount === 0) return "No messages";
  return snippet;
}

export function filterAndSortChats({
  chats,
  query,
  filter,
  spaceNames,
  ftsHits,
  now = Date.now()
}: {
  readonly chats: ReadonlyArray<ArchivedSession>;
  readonly query: string;
  readonly filter: ArchiveFilterState;
  readonly spaceNames: ReadonlyMap<string, string>;
  readonly ftsHits: ReadonlyMap<string, ChatSearchChat>;
  readonly now?: number;
}): ArchiveRowItem[] {
  const q = query.trim().toLowerCase();
  const kept = chats.filter((session) => {
    if (filter.onlyEmpty && session.message_count > 0) return false;
    if (filter.onlyOld && !isOlderThanDays(session.archived_at, ARCHIVE_OLD_DAYS, now)) {
      return false;
    }
    const sid = spaceIdOf(session.space);
    if (filter.spaceId === "none" && sid !== null) return false;
    if (filter.spaceId !== "all" && filter.spaceId !== "none" && sid !== filter.spaceId) {
      return false;
    }
    if (!q) return true;
    if (ftsHits.has(session.session_id)) return true;
    const title = archivedChatName(session).toLowerCase();
    if (title.includes(q)) return true;
    const first =
      session.first_line.kind === FIRST_LINE.line ? session.first_line.text.toLowerCase() : "";
    if (first.includes(q)) return true;
    const spaceName = sid === null ? "" : (spaceNames.get(sid) ?? "").toLowerCase();
    return spaceName.includes(q);
  });

  const sorted = [...kept].sort((a, b) => {
    if (filter.sort === ARCHIVE_SORT.messages) {
      return (
        b.message_count - a.message_count ||
        b.archived_at.localeCompare(a.archived_at) ||
        a.session_id.localeCompare(b.session_id)
      );
    }
    if (filter.sort === ARCHIVE_SORT.oldest) {
      return a.archived_at.localeCompare(b.archived_at) || a.session_id.localeCompare(b.session_id);
    }
    return b.archived_at.localeCompare(a.archived_at) || b.session_id.localeCompare(a.session_id);
  });

  return sorted.map((session): ArchiveRowItem => {
    const sid = spaceIdOf(session.space);
    const name = archivedChatName(session);
    const hit = ftsHits.get(session.session_id);
    const snippet =
      session.first_line.kind === FIRST_LINE.line && session.first_line.text.trim() !== name
        ? trimSnippet(session.first_line.text)
        : null;
    const when = `Archived ${archivedWhen(session.archived_at, now)}`;
    const count =
      session.message_count === 0 ? "No messages" : countOf(session.message_count, "message");
    const messageMatch =
      hit?.match === CHAT_SEARCH_MATCH.message
        ? { text: hit.hit.snippet, ranges: hit.hit.ranges }
        : undefined;
    const lead = chatLeadLine(messageMatch, session.message_count, snippet);
    const parts =
      session.message_count === 0
        ? [lead, when]
        : [lead, when, count].filter((p): p is string => Boolean(p));
    return {
      id: session.session_id,
      name,
      nameRanges: hit !== undefined && hit.name_ranges.length > 0 ? hit.name_ranges : undefined,
      tag: sid === null ? undefined : spaceNames.get(sid),
      line: parts.join(" · "),
      messageMatch,
      preview: { kind: "chat", session }
    };
  });
}

export function filterAndSortSpaces({
  spaces,
  chats,
  query,
  sort,
  now = Date.now()
}: {
  readonly spaces: ReadonlyArray<Space>;
  readonly chats: ReadonlyArray<ArchivedSession>;
  readonly query: string;
  readonly sort: ArchiveSort;
  readonly now?: number;
}): ArchiveRowItem[] {
  const q = query.trim().toLowerCase();
  const chatCounts = new Map<string, number>();
  for (const chat of chats) {
    const sid = spaceIdOf(chat.space);
    if (sid !== null) chatCounts.set(sid, (chatCounts.get(sid) ?? 0) + 1);
  }
  const kept = spaces.filter((space) => {
    if (!q) return true;
    return space.name.toLowerCase().includes(q);
  });
  const archivedIso = (s: Space) =>
    s.state.kind === SPACE_STATE.archived ? s.state.archived_at : s.updated_at;
  const sorted = [...kept].sort((a, b) =>
    sort === ARCHIVE_SORT.oldest
      ? archivedIso(a).localeCompare(archivedIso(b))
      : archivedIso(b).localeCompare(archivedIso(a))
  );
  return sorted.map((space): ArchiveRowItem => {
    const when =
      space.state.kind === SPACE_STATE.archived
        ? `Archived ${archivedWhen(space.state.archived_at, now)}`
        : "Archived";
    const count = chatCounts.get(space.space_id) ?? 0;
    const parts = [when, ...(count > 0 ? [countOf(count, "chat")] : [])];
    return {
      id: space.space_id,
      name: space.name,
      line: parts.join(" · "),
      preview: { kind: "space", space }
    };
  });
}

export function filterAndSortMemory({
  pages,
  query,
  sort,
  now = Date.now()
}: {
  readonly pages: ReadonlyArray<WikiPageSummary>;
  readonly query: string;
  readonly sort: ArchiveSort;
  readonly now?: number;
}): ArchiveRowItem[] {
  const q = query.trim().toLowerCase();
  const kept = pages.filter((page) => {
    if (!q) return true;
    const excerpt = (wikiExcerptText(page.excerpt) ?? "").toLowerCase();
    return (
      page.title.toLowerCase().includes(q) ||
      page.path.toLowerCase().includes(q) ||
      excerpt.includes(q)
    );
  });
  const updatedIso = (p: WikiPageSummary) => wikiMomentAt(p.updated) ?? "";
  const sorted = [...kept].sort((a, b) =>
    sort === ARCHIVE_SORT.oldest
      ? updatedIso(a).localeCompare(updatedIso(b))
      : updatedIso(b).localeCompare(updatedIso(a))
  );
  return sorted.map((page): ArchiveRowItem => {
    const rawExcerpt = wikiExcerptText(page.excerpt)?.trim() || null;
    const excerpt = rawExcerpt === null ? null : trimSnippet(rawExcerpt);
    const at = wikiMomentAt(page.updated);
    const when = at === null ? "Archived" : `Archived ${archivedWhen(at, now)}`;
    return {
      id: page.pageId,
      name: page.title,
      tag: page.path,
      tagMono: true,
      line: [excerpt, when].filter(Boolean).join(" · "),
      preview: { kind: "memory", page }
    };
  });
}

export function rangeIds(
  orderedIds: ReadonlyArray<string>,
  anchorId: string | null,
  targetId: string
): ReadonlyArray<string> {
  if (anchorId === null) return [targetId];
  const from = orderedIds.indexOf(anchorId);
  const to = orderedIds.indexOf(targetId);
  if (from < 0 || to < 0) return [targetId];
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return orderedIds.slice(start, end + 1);
}
