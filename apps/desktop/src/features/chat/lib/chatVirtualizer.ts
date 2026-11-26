import type { ValueTable } from "@/lib/valueTable";
import { CHAT_ROLE } from "@/domain/chat/chatRole";
import { CSS_POSITION } from "@/lib/dom/cssValues";
import {
  equalChatGroupMarks,
  readChatGroupMark,
  joinsChatSurfaces,
  type ChatGroupMark
} from "@/domain/chat/chatGroups";
import type { SenderRun } from "@/domain/chat/senderRuns";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import { RELATIVE_SIDE, type RelativeSide } from "@/lib/relativeSide";

export type ChatWindowOpening =
  | { readonly kind: "tail" }
  | { readonly kind: "row"; readonly index: number };

export const CHAT_WINDOW_OPENING_KIND: ValueTable<ChatWindowOpening["kind"]> = {
  row: "row",
  tail: "tail"
};

export const TAIL_OPENING: ChatWindowOpening = { kind: CHAT_WINDOW_OPENING_KIND.tail };

const CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX = 280;
const CHAT_VIRTUAL_OVERSCAN = 4;
const CHAT_ROW_HEIGHT_EPSILON_PX = 0.5;

const CHAT_GAP_KIND = {
  none: "none",
  seam: "seam",
  group: "group",
  stack: "stack",
  block: "block",
  turn: "turn"
} as const;
export type ChatGapKind = (typeof CHAT_GAP_KIND)[keyof typeof CHAT_GAP_KIND];

export type ChatGapLadder = Readonly<Record<ChatGapKind, number>>;

const DEFAULT_CHAT_GAP_LADDER: ChatGapLadder = {
  none: 0,
  seam: 8,
  group: 4,
  stack: 4,
  block: 16,
  turn: 24
};

export function sameChatGapLadder(a: ChatGapLadder, b: ChatGapLadder): boolean {
  return (
    a.none === b.none &&
    a.seam === b.seam &&
    a.group === b.group &&
    a.stack === b.stack &&
    a.block === b.block &&
    a.turn === b.turn
  );
}

const CHAT_GAP_KINDS: readonly ChatGapKind[] = Object.values(CHAT_GAP_KIND);

let readLadder: { readonly readingSize: string; readonly ladder: ChatGapLadder } | undefined;

export function knownChatGapLadder(): ChatGapLadder {
  const readingSize = document.documentElement.dataset.readingSize ?? "";
  return readLadder?.readingSize === readingSize ? readLadder.ladder : DEFAULT_CHAT_GAP_LADDER;
}

export function chatGapLadderAt(host: HTMLElement, previous: ChatGapLadder): ChatGapLadder {
  const readingSize = document.documentElement.dataset.readingSize ?? "";
  if (readLadder?.readingSize === readingSize) return readLadder.ladder;
  const probes = new Map<ChatGapKind, HTMLDivElement>();
  for (const kind of CHAT_GAP_KINDS) {
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.className = "chat-row";
    probe.dataset.gap = kind;
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;height:0;";
    probes.set(kind, probe);
  }
  host.append(...probes.values());
  let readable = true;
  const px = (kind: ChatGapKind): number => {
    const probe = probes.get(kind);
    const value = probe ? Number.parseFloat(getComputedStyle(probe).marginTop) : Number.NaN;
    if (Number.isFinite(value) && (value > 0 || kind === CHAT_GAP_KIND.none)) return value;
    readable = false;
    return previous[kind];
  };
  const ladder: ChatGapLadder = {
    none: px("none"),
    seam: px("seam"),
    group: px("group"),
    stack: px("stack"),
    block: px("block"),
    turn: px("turn")
  };
  for (const probe of probes.values()) probe.remove();
  if (readable) readLadder = { readingSize, ladder };
  return ladder;
}

export interface ChatVirtualEntry {
  key: string;
  gapBefore?: ChatGapKind;
  estimatedHeightPx?: number;
  blockKeys?: readonly string[];
}

const CHAT_ROW_EDGE = { bubble: "bubble", card: "card", user: "user" } as const;
type ChatRowEdge = (typeof CHAT_ROW_EDGE)[keyof typeof CHAT_ROW_EDGE] | null;
export interface ChatRowEdges {
  readonly top: ChatRowEdge;
  readonly bottom: ChatRowEdge;
  readonly topMark?: ChatGroupMark | null;
  readonly bottomMark?: ChatGroupMark | null;
}

const NO_EDGES: ReadonlyMap<string, ChatRowEdges> = new Map();
const NEITHER: ChatRowEdges = { top: null, bottom: null };
const EDGE_SELECTOR = '[data-chat-role]:not([data-chat-role="work"])';

export function chatRowEdges(row: HTMLElement): ChatRowEdges {
  const shown = [...row.querySelectorAll<HTMLElement>(EDGE_SELECTOR)].filter(
    (element) => element.offsetParent !== null
  );
  const first = shown[0];
  const last = shown.at(-1);
  if (first === undefined || last === undefined) return NEITHER;
  return {
    top: nothingBeside(row, first, "before") ? edgeOf(first) : null,
    bottom: nothingBeside(row, last, "after") ? edgeOf(last) : null,
    topMark: readChatGroupMark(first),
    bottomMark: readChatGroupMark(last)
  };
}

function nothingBeside(row: HTMLElement, surface: HTMLElement, side: RelativeSide): boolean {
  const step = (element: Element): Element | null =>
    side === RELATIVE_SIDE.after ? element.nextElementSibling : element.previousElementSibling;
  for (let node: HTMLElement = surface; node !== row;) {
    for (let sibling = step(node); sibling !== null; sibling = step(sibling)) {
      if (!(sibling instanceof HTMLElement) || sibling.offsetHeight === 0) continue;
      const position = getComputedStyle(sibling).position;
      if (position !== CSS_POSITION.absolute && position !== CSS_POSITION.fixed) return false;
    }
    if (node.parentElement === null) return false;
    node = node.parentElement;
  }
  return true;
}

function edgeOf(element: HTMLElement): ChatRowEdge {
  const role = element.dataset["chatRole"];
  if (role === CHAT_ROLE.user) return "user";
  return role === CHAT_ROLE.system ? "card" : "bubble";
}

export function sameChatRowEdges(a: ChatRowEdges | undefined, b: ChatRowEdges): boolean {
  return (
    (a?.top ?? null) === b.top &&
    (a?.bottom ?? null) === b.bottom &&
    equalChatGroupMarks(a?.topMark, b.topMark) &&
    equalChatGroupMarks(a?.bottomMark, b.bottomMark)
  );
}

export interface ChatVirtualLayout {
  keys: string[];
  indexByKey: Map<string, number>;
  topOffsetsPx: number[];
  heightsPx: number[];
  gapsBefore: ChatGapKind[];
  joinsBefore: boolean[];
  totalHeightPx: number;
}

interface ChatVirtualRange {
  startIndex: number;
  endIndex: number;
}

export function buildChatVirtualLayout(
  entries: readonly ChatVirtualEntry[],
  measuredHeightsByKey: ReadonlyMap<string, number>,
  ladder: ChatGapLadder = DEFAULT_CHAT_GAP_LADDER,
  edges: ReadonlyMap<string, ChatRowEdges> = NO_EDGES
): ChatVirtualLayout {
  const keys: string[] = [];
  const indexByKey = new Map<string, number>();
  const topOffsetsPx: number[] = [];
  const heightsPx: number[] = [];
  const gapsBefore: ChatGapKind[] = [];
  const joinsBefore: boolean[] = [];
  let totalHeightPx = 0;

  entries.forEach((entry, index) => {
    if (indexByKey.has(entry.key)) {
      throw new Error(`Duplicate chat virtual row key: ${entry.key}`);
    }
    const measured = measuredHeightsByKey.get(entry.key);
    const height = Math.max(
      1,
      measured ?? entry.estimatedHeightPx ?? CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX
    );
    const above = entries[index - 1];
    const aboveEdges = above === undefined ? undefined : edges.get(above.key);
    const ownEdges = edges.get(entry.key);
    const meetsBelow = aboveEdges?.bottom ?? null;
    const meetsAbove = ownEdges?.top ?? null;
    const stacks =
      meetsBelow !== null &&
      meetsAbove !== null &&
      joinsChatSurfaces(
        roleOfEdge(meetsBelow),
        roleOfEdge(meetsAbove),
        aboveEdges?.bottomMark,
        ownEdges?.topMark
      );
    joinsBefore.push(stacks);
    let gap: ChatGapKind = entry.gapBefore ?? "seam";
    if (index === 0) gap = "none";
    else if (stacks) gap = "stack";
    else if (meetsBelow !== null && meetsAbove !== null) gap = "block";
    totalHeightPx += ladder[gap];
    keys.push(entry.key);
    gapsBefore.push(gap);
    indexByKey.set(entry.key, index);
    for (const block of entry.blockKeys ?? []) indexByKey.set(block, index);
    topOffsetsPx.push(totalHeightPx);
    heightsPx.push(height);
    totalHeightPx += height;
  });

  return { keys, indexByKey, topOffsetsPx, heightsPx, gapsBefore, joinsBefore, totalHeightPx };
}

function roleOfEdge(edge: Exclude<ChatRowEdge, null>): "user" | "agent" | "system" {
  if (edge === CHAT_ROW_EDGE.user) return "user";
  if (edge === CHAT_ROW_EDGE.card) return "system";
  return "agent";
}

export function visibleChatRange({
  layout,
  scrollTopPx,
  viewportHeightPx,
  overscanCount = CHAT_VIRTUAL_OVERSCAN
}: {
  layout: ChatVirtualLayout;
  scrollTopPx: number;
  viewportHeightPx: number;
  overscanCount?: number;
}): ChatVirtualRange {
  const count = layout.keys.length;
  if (count === 0) return { startIndex: 0, endIndex: 0 };
  const viewportStart = Math.max(0, scrollTopPx);
  const viewportEnd = Math.max(viewportStart, viewportStart + Math.max(0, viewportHeightPx));
  const first = firstItemEndingAfter(layout, viewportStart);
  const lastExclusive = firstItemStartingAtOrAfter(layout, viewportEnd);
  return {
    startIndex: Math.max(0, first - overscanCount),
    endIndex: Math.min(count, Math.max(first + 1, lastExclusive) + overscanCount)
  };
}

export type ChatWindowSegment =
  | { readonly kind: "spacer"; readonly key: string; readonly heightPx: number }
  | {
      readonly kind: "row";
      readonly key: string;
      readonly index: number;
      readonly gap: ChatGapKind;
      readonly joinAbove: boolean;
      readonly joinBelow: boolean;
    };

export const CHAT_WINDOW_SEGMENT_KIND: ValueTable<ChatWindowSegment["kind"]> = {
  row: "row",
  spacer: "spacer"
};

export function chatWindowSegments(
  layout: ChatVirtualLayout,
  drawn: readonly number[],
  ladder: ChatGapLadder
): ChatWindowSegment[] {
  const segments: ChatWindowSegment[] = [];
  let end = 0;
  for (const index of drawn) {
    const key = layout.keys[index];
    const top = layout.topOffsetsPx[index];
    const height = layout.heightsPx[index];
    const gap = layout.gapsBefore[index];
    if (key === undefined || top === undefined || height === undefined || gap === undefined)
      continue;
    const spacer = top - ladder[gap] - end;
    if (spacer > 0) segments.push({ kind: "spacer", key: `spacer:${key}`, heightPx: spacer });
    segments.push({
      kind: "row",
      key,
      index,
      gap,
      joinAbove: layout.joinsBefore[index] === true,
      joinBelow: layout.joinsBefore[index + 1] === true
    });
    end = top + height;
  }
  const rest = layout.totalHeightPx - end;
  if (segments.length > 0 && rest > 0)
    segments.push({ kind: "spacer", key: "spacer:end", heightPx: rest });
  return segments;
}

export function planChatWindow({
  layout,
  entries,
  heights,
  ladder,
  edges,
  pagePx,
  topPx,
  heightPx,
  pinned
}: {
  readonly layout: ChatVirtualLayout;
  readonly entries: readonly ChatVirtualEntry[];
  readonly heights: ReadonlyMap<string, number>;
  readonly ladder: ChatGapLadder;
  readonly edges: ReadonlyMap<string, ChatRowEdges>;
  readonly pagePx: ReadonlyMap<string, number>;
  readonly topPx: number;
  readonly heightPx: number;
  readonly pinned: readonly number[];
}): {
  readonly layout: ChatVirtualLayout;
  readonly drawn: number[];
  readonly heights: ReadonlyMap<string, number>;
} {
  const rows = [...pagePx].filter(([key]) => layout.indexByKey.has(key));
  const recordedHeights = recordChatRowHeights({ heights, rows });
  let changed = false;
  for (const [key, next] of rows) {
    const index = layout.indexByKey.get(key);
    if (index === undefined) continue;
    const estimate = layout.heightsPx[index] ?? next;
    const recorded = Math.max(1, recordedHeights.get(key) ?? estimate);
    if (Math.abs(recorded - estimate) >= CHAT_ROW_HEIGHT_EPSILON_PX) changed = true;
  }
  const planned = changed
    ? buildChatVirtualLayout(entries, recordedHeights, ladder, edges)
    : layout;
  return {
    layout: planned,
    drawn: chatDrawnIndexes({ layout: planned, topPx, heightPx, pinned }),
    heights: recordedHeights
  };
}

function chatDrawnIndexes({
  layout,
  topPx,
  heightPx,
  pinned
}: {
  readonly layout: ChatVirtualLayout;
  readonly topPx: number;
  readonly heightPx: number;
  readonly pinned: readonly number[];
}): number[] {
  const range = visibleChatRange({ layout, scrollTopPx: topPx, viewportHeightPx: heightPx });
  const indexes = new Set(rangeIndexes(range));
  for (const index of pinned) if (index >= 0 && index < layout.keys.length) indexes.add(index);
  return [...indexes].sort((left, right) => left - right);
}

export function chatOpeningIndexes({
  layout,
  heightPx,
  at
}: {
  readonly layout: ChatVirtualLayout;
  readonly heightPx: number;
  readonly at: ChatWindowOpening;
}): number[] {
  const topPx =
    at.kind === CHAT_WINDOW_OPENING_KIND.tail
      ? layout.totalHeightPx - heightPx
      : (layout.topOffsetsPx[at.index] ?? 0) - heightPx / 2;
  return rangeIndexes(
    visibleChatRange({ layout, scrollTopPx: Math.max(0, topPx), viewportHeightPx: heightPx })
  );
}

function rangeIndexes(range: ChatVirtualRange): number[] {
  const indexes: number[] = [];
  for (let index = range.startIndex; index < range.endIndex; index += 1) indexes.push(index);
  return indexes;
}

function firstItemEndingAfter(layout: ChatVirtualLayout, value: number): number {
  let low = 0;
  let high = layout.keys.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const end = (layout.topOffsetsPx[mid] ?? 0) + (layout.heightsPx[mid] ?? 0);
    if (end <= value) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, Math.max(0, layout.keys.length - 1));
}

function firstItemStartingAtOrAfter(layout: ChatVirtualLayout, value: number): number {
  let low = 0;
  let high = layout.keys.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((layout.topOffsetsPx[mid] ?? 0) < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function recordChatRowHeights({
  heights,
  rows
}: {
  readonly heights: ReadonlyMap<string, number>;
  readonly rows: Iterable<readonly [string, number]>;
}): ReadonlyMap<string, number> {
  let updated: Map<string, number> | undefined;
  for (const [key, next] of rows) {
    const measured = (updated ?? heights).get(key);
    if (measured !== undefined && Math.abs(next - measured) < CHAT_ROW_HEIGHT_EPSILON_PX) continue;
    updated ??= new Map(heights);
    updated.set(key, next);
  }
  return updated ?? heights;
}

export function chatTurnRows({
  runs,
  segments
}: {
  readonly runs: readonly SenderRun[];
  readonly segments: readonly MessageSegment[];
}): Map<string, number> {
  const byTurn = new Map<string, number>();
  runs.forEach((run, index) => {
    for (const at of run.indexes) {
      const segment = segments[at];
      if (segment?.turnId) byTurn.set(segment.turnId, index);
      if (segment?.userId) byTurn.set(segment.userId, index);
    }
  });
  return byTurn;
}
