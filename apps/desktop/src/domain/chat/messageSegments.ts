import { UI_ROLE } from "@/stores/message-types";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import { isHiddenTurnBoundary } from "@/domain/chat/messageVisibility";

export type MessageSegment = { turnId: string | null; userId: string | null; childIds: string[] };

export function messageSegmentKey(segment: MessageSegment): string {
  if (segment.turnId !== null) return `turn:${segment.turnId}`;
  if (segment.userId !== null) return `owner:${segment.userId}`;
  const childId = segment.childIds[0];
  if (childId !== undefined) return `message:${childId}`;
  throw new Error("Transcript segment has no row identity");
}

export type MessageSegmentRelation = "same-turn" | "independent";

export function messageSegmentRelation({
  previous,
  current,
  displayOf
}: {
  previous: readonly MessageSegment[];
  current: MessageSegment;
  displayOf: (messageId: string) => Pick<TranscriptDisplayMeta, "turnId"> | undefined;
}): MessageSegmentRelation {
  if (current.turnId === null) return "independent";
  return previous.some(
    (s) =>
      s.turnId === current.turnId ||
      [s.userId, ...s.childIds].some(
        (id) => id !== null && displayOf(id)?.turnId === current.turnId
      )
  )
    ? "same-turn"
    : "independent";
}

function projectSegments(
  ids: readonly string[],
  display: ReadonlyMap<string, TranscriptDisplayMeta>,
  visibleIds: readonly string[]
): MessageSegment[] {
  type OpenSegment = MessageSegment & { showWhenEmpty: boolean };
  const visible = new Set(visibleIds);
  const out: MessageSegment[] = [];
  const nextDurableTurnIds: Array<string | null> = new Array(ids.length).fill(null);
  let nextTurn: string | null = null;
  for (let i = ids.length - 1; i >= 0; i -= 1) {
    nextDurableTurnIds[i] = nextTurn;
    nextTurn = display.get(ids[i] ?? "")?.turnId ?? nextTurn;
  }
  let current: OpenSegment | null = null;
  const flush = () => {
    if (
      current &&
      (current.showWhenEmpty || current.userId !== null || current.childIds.length > 0)
    )
      out.push({ turnId: current.turnId, userId: current.userId, childIds: current.childIds });
    current = null;
  };

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    const m = id === undefined ? undefined : display.get(id);
    if (id === undefined || m === undefined || m.isCorrespondence) continue;
    const durableTurnId = m.turnId;

    if (durableTurnId !== null) {
      if (
        m.isArrival &&
        current &&
        current.turnId !== null &&
        current.turnId !== durableTurnId &&
        current.turnId === nextDurableTurnIds[i]
      ) {
        if (visible.has(id) || m.hasTraceContent) current.childIds.push(id);
        continue;
      }
      if (!current || current.turnId !== durableTurnId) {
        flush();
        current = {
          turnId: durableTurnId,
          userId: null,
          childIds: [],
          showWhenEmpty: id === durableTurnId
        };
      }
      if ((!visible.has(id) && !m.hasTraceContent) || (id === durableTurnId && !visible.has(id)))
        continue;
      if ((m.role === UI_ROLE.user || m.role === UI_ROLE.automation) && id === durableTurnId)
        current.userId = id;
      else current.childIds.push(id);
      continue;
    }

    if (m.role === UI_ROLE.user && m.hasTraceContent && !visible.has(id)) {
      flush();
      out.push({ turnId: null, userId: id, childIds: [] });
      continue;
    }
    if (
      isHiddenTurnBoundary({ role: m.role, hiddenPrompt: m.hiddenPrompt, startsTurn: m.startsTurn })
    ) {
      flush();
      current = {
        turnId: id,
        userId: null,
        childIds: [],
        showWhenEmpty: m.role === UI_ROLE.automation && m.hasAutomationPrompt
      };
      continue;
    }
    if (!visible.has(id)) continue;

    if (m.role === UI_ROLE.user || m.role === UI_ROLE.automation) {
      flush();
      current = { turnId: id, userId: id, childIds: [], showWhenEmpty: false };
    } else if (m.role === UI_ROLE.status || m.role === UI_ROLE.error) {
      if (current && current.turnId !== null && current.turnId === nextDurableTurnIds[i])
        current.childIds.push(id);
      else {
        flush();
        out.push({ turnId: null, userId: null, childIds: [id] });
      }
    } else {
      current ??= { turnId: null, userId: null, childIds: [], showWhenEmpty: false };
      current.childIds.push(id);
    }
  }
  flush();

  const lastByTurn = new Map<string, number>();
  out.forEach((s, i) => {
    if (s.turnId !== null) lastByTurn.set(s.turnId, i);
  });
  if (lastByTurn.size === out.filter((s) => s.turnId !== null).length) return out;
  const merged = new Map<string, MessageSegment>();
  for (const s of out) {
    if (s.turnId === null) continue;
    const held = merged.get(s.turnId);
    merged.set(
      s.turnId,
      held
        ? {
            turnId: s.turnId,
            userId: held.userId ?? s.userId,
            childIds: [...held.childIds, ...s.childIds]
          }
        : s
    );
  }
  return out.flatMap((s, i) => {
    if (s.turnId === null) return [s];
    return lastByTurn.get(s.turnId) === i ? [merged.get(s.turnId) ?? s] : [];
  });
}

export const messageSegmentHasContent = (
  segment: MessageSegment,
  display: ReadonlyMap<string, TranscriptDisplayMeta>,
  hosts: ReadonlySet<string> | null
): boolean =>
  [segment.turnId, segment.userId].some((k) => k !== null && hosts?.has(k) === true) ||
  [segment.userId, segment.turnId, ...segment.childIds].some(
    (id) =>
      id !== null && (display.get(id)?.hasConversationContent || display.get(id)?.hasTraceContent)
  );

export type MessageSegmentsSelector = (input: {
  readonly ids: readonly string[];
  readonly visibleIds: readonly string[];
  readonly display: ReadonlyMap<string, TranscriptDisplayMeta>;
  readonly activeTurnId: string | null;
  readonly hosts: ReadonlySet<string> | null;
}) => MessageSegment[];

export function createMessageSegmentsSelector(): MessageSegmentsSelector {
  let previous: MessageSegment[] = [];
  return ({ ids, visibleIds, display, activeTurnId, hosts }) => {
    const byId = new Map(previous.map((s) => [messageSegmentKey(s), s]));
    const segmented = projectSegments(ids, display, visibleIds);
    const withActiveShell =
      activeTurnId !== null &&
      ids.some((id) => display.get(id)?.turnId === activeTurnId) &&
      !segmented.some((s) => s.turnId === activeTurnId)
        ? [...segmented, { turnId: activeTurnId, userId: null, childIds: [] }]
        : segmented;
    const next = withActiveShell
      .filter(
        (s) =>
          (s.turnId !== null && s.turnId === activeTurnId) ||
          messageSegmentHasContent(s, display, hosts)
      )
      .map((s) => replaceEqualDeep(byId.get(messageSegmentKey(s)), s));
    if (next.length !== previous.length || next.some((s, i) => s !== previous[i])) previous = next;
    return previous;
  };
}
