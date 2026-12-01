import {
  equalChatGroupMarks,
  readChatGroupMark,
  joinsChatSurfaces,
  type ChatGroupMark
} from "@/domain/chat/chatGroups";
import type { SenderRun } from "@/domain/chat/senderRuns";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import { type RelativeSide } from "@/lib/relativeSide";

export type ChatWindowOpening =
  | { readonly kind: "tail" }
  | { readonly kind: "row"; readonly index: number };

export const TAIL_OPENING: ChatWindowOpening = { kind: "tail" };

export const CHAT_VIRTUAL_ESTIMATED_HEIGHT_PX = 280;
export const CHAT_VIRTUAL_OVERSCAN = 4;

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

type ChatRowEdge = "bubble" | "card" | "user" | null;
export interface ChatRowEdges {
  readonly top: ChatRowEdge;
  readonly bottom: ChatRowEdge;
  readonly empty?: boolean;
  readonly topMark?: ChatGroupMark | null;
  readonly bottomMark?: ChatGroupMark | null;
}

const NO_EDGES: ReadonlyMap<string, ChatRowEdges> = new Map();
const NEITHER: ChatRowEdges = { top: null, bottom: null };
const EMPTY: ChatRowEdges = { top: null, bottom: null, empty: true };
const EDGE_SELECTOR = '[data-chat-role]:not([data-chat-role="work"])';

export function chatRowEdges(row: HTMLElement): ChatRowEdges {
  const rect = row.getBoundingClientRect();
  if (getComputedStyle(row).display === "none" || (rect.width > 0 && rect.height === 0)) {
    return EMPTY;
  }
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
    side === "after" ? element.nextElementSibling : element.previousElementSibling;
  for (let node: HTMLElement = surface; node !== row;) {
    for (let sibling = step(node); sibling !== null; sibling = step(sibling)) {
      if (!(sibling instanceof HTMLElement) || sibling.offsetHeight === 0) continue;
      const position = getComputedStyle(sibling).position;
      if (position !== "absolute" && position !== "fixed") return false;
    }
    if (node.parentElement === null) return false;
    node = node.parentElement;
  }
  return true;
}

function edgeOf(element: HTMLElement): ChatRowEdge {
  const role = element.dataset["chatRole"];
  if (role === "user") return "user";
  return role === "system" ? "card" : "bubble";
}

export function sameChatRowEdges(a: ChatRowEdges | undefined, b: ChatRowEdges): boolean {
  return (
    (a?.top ?? null) === b.top &&
    (a?.bottom ?? null) === b.bottom &&
    (a?.empty ?? false) === (b.empty ?? false) &&
    equalChatGroupMarks(a?.topMark, b.topMark) &&
    equalChatGroupMarks(a?.bottomMark, b.bottomMark)
  );
}

export interface ChatEntryGeometry {
  readonly indexByKey: ReadonlyMap<string, number>;
  readonly gapsBefore: readonly ChatGapKind[];
  readonly joinsBefore: readonly boolean[];
  readonly joinsAfter: readonly boolean[];
}

const GAP_PRIORITY: Readonly<Record<ChatGapKind, number>> = {
  none: 0,
  group: 1,
  stack: 1,
  seam: 2,
  block: 3,
  turn: 4
};

function widerGap(left: ChatGapKind | undefined, right: ChatGapKind): ChatGapKind {
  if (left === undefined) return right;
  return GAP_PRIORITY[left] >= GAP_PRIORITY[right] ? left : right;
}

export function computeChatEntryGeometry(
  entries: readonly ChatVirtualEntry[],
  edges: ReadonlyMap<string, ChatRowEdges> = NO_EDGES
): ChatEntryGeometry {
  const indexByKey = new Map<string, number>();
  const gapsBefore: ChatGapKind[] = [];
  const joinsBefore: boolean[] = [];
  const joinsAfter: boolean[] = entries.map(() => false);
  let previousVisibleIndex: number | null = null;
  let previousVisibleEdges: ChatRowEdges | undefined;
  let skippedGap: ChatGapKind | undefined;

  entries.forEach((entry, index) => {
    if (indexByKey.has(entry.key)) {
      throw new Error(`Duplicate chat virtual row key: ${entry.key}`);
    }
    const ownEdges = edges.get(entry.key);
    indexByKey.set(entry.key, index);
    for (const block of entry.blockKeys ?? []) indexByKey.set(block, index);
    if (ownEdges?.empty === true) {
      if (previousVisibleIndex !== null) {
        skippedGap = widerGap(skippedGap, entry.gapBefore ?? "seam");
      }
      joinsBefore.push(false);
      gapsBefore.push("none");
      return;
    }
    const baseGap = widerGap(skippedGap, entry.gapBefore ?? "seam");
    skippedGap = undefined;
    const meetsBelow = previousVisibleEdges?.bottom ?? null;
    const meetsAbove = ownEdges?.top ?? null;
    const stacks =
      previousVisibleIndex !== null &&
      meetsBelow !== null &&
      meetsAbove !== null &&
      joinsChatSurfaces(
        roleOfEdge(meetsBelow),
        roleOfEdge(meetsAbove),
        previousVisibleEdges?.bottomMark,
        ownEdges?.topMark
      );
    joinsBefore.push(stacks);
    if (stacks && previousVisibleIndex !== null) joinsAfter[previousVisibleIndex] = true;
    let gap: ChatGapKind = baseGap;
    if (previousVisibleIndex === null) gap = "none";
    else if (stacks) gap = "stack";
    else if (meetsBelow !== null && meetsAbove !== null) gap = "block";
    gapsBefore.push(gap);
    previousVisibleIndex = index;
    previousVisibleEdges = ownEdges;
  });

  return { indexByKey, gapsBefore, joinsBefore, joinsAfter };
}

function roleOfEdge(edge: Exclude<ChatRowEdge, null>): "user" | "agent" | "system" {
  if (edge === "user") return "user";
  if (edge === "card") return "system";
  return "agent";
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
