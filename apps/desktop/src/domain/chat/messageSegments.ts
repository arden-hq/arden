import { UI_ROLE } from "@/stores/message-types";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { Role } from "@/stores";
import { isHiddenTurnBoundary } from "@/domain/chat/messageVisibility";

export type MessageSegment = {
  turnId: string | null;
  userId: string | null;
  childIds: string[];
};

export function messageSegmentKey(segment: MessageSegment): string {
  if (segment.turnId !== null) return `turn:${segment.turnId}`;
  if (segment.userId !== null) return `owner:${segment.userId}`;
  const childId = segment.childIds[0];
  if (childId !== undefined) return `message:${childId}`;
  throw new Error("Transcript segment has no row identity");
}

export const MESSAGE_SEGMENT_RELATION = {
  sameTurn: "same-turn",
  independent: "independent"
} as const;
export type MessageSegmentRelation =
  (typeof MESSAGE_SEGMENT_RELATION)[keyof typeof MESSAGE_SEGMENT_RELATION];

export function messageSegmentRelation({
  previous,
  current,
  displayOf
}: {
  previous: readonly MessageSegment[];
  current: MessageSegment;
  displayOf: (messageId: string) => Pick<TranscriptDisplayMeta, "turnId"> | undefined;
}): MessageSegmentRelation {
  const currentTurnId = current.turnId;
  if (currentTurnId === null) return "independent";
  const sharesTurn = previous.some((segment) => {
    if (segment.turnId === currentTurnId) return true;
    return [segment.userId, ...segment.childIds].some(
      (id) => id !== null && displayOf(id)?.turnId === currentTurnId
    );
  });
  return sharesTurn ? "same-turn" : "independent";
}

function messageSegments({
  ids,
  roles,
  turnIds = [],
  hiddenPromptFlags = [],
  startsTurnFlags = [],
  automationPromptFlags = [],
  arrivalFlags = [],
  correspondenceFlags = [],
  traceFlags = [],
  visibleIds
}: {
  ids: string[];
  roles: (Role | null)[];
  turnIds?: Array<string | null | undefined>;
  hiddenPromptFlags?: boolean[];
  startsTurnFlags?: boolean[];
  automationPromptFlags?: boolean[];
  arrivalFlags?: boolean[];
  correspondenceFlags?: boolean[];
  traceFlags?: boolean[];
  visibleIds: string[];
}): MessageSegment[] {
  type OpenSegment = MessageSegment & { showWhenEmpty: boolean };
  const visible = new Set(visibleIds);
  const out: MessageSegment[] = [];
  const nextDurableTurnIds: Array<string | null> = new Array(ids.length).fill(null);
  let nextDurableTurnId: string | null = null;
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    nextDurableTurnIds[index] = nextDurableTurnId;
    nextDurableTurnId = turnIds[index] ?? nextDurableTurnId;
  }
  let current: OpenSegment | null = null;
  const flush = () => {
    if (
      current &&
      (current.showWhenEmpty || current.userId !== null || current.childIds.length > 0)
    ) {
      out.push({
        turnId: current.turnId,
        userId: current.userId,
        childIds: current.childIds
      });
    }
    current = null;
  };

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    const role = roles[i];
    if (id === undefined || role === undefined) continue;
    const durableTurnId = turnIds[i] ?? null;
    const correspondence = correspondenceFlags[i] === true;
    if (correspondence) continue;

    if (durableTurnId !== null) {
      if (
        arrivalFlags[i] === true &&
        current !== null &&
        current.turnId !== null &&
        current.turnId !== durableTurnId &&
        current.turnId === nextDurableTurnIds[i]
      ) {
        if (visible.has(id) || traceFlags[i] === true) current.childIds.push(id);
        continue;
      }
      if (current === null || current.turnId !== durableTurnId) {
        flush();
        current = {
          turnId: durableTurnId,
          userId: null,
          childIds: [],
          showWhenEmpty: id === durableTurnId
        };
      }
      const target = current;

      if (!visible.has(id) && !traceFlags[i]) continue;
      if (id === durableTurnId && !visible.has(id)) continue;

      if (
        !correspondence &&
        (role === UI_ROLE.user || role === UI_ROLE.automation) &&
        id === durableTurnId
      ) {
        target.userId = id;
      } else {
        target.childIds.push(id);
      }
      continue;
    }

    if (role === UI_ROLE.user && traceFlags[i] === true && !visible.has(id)) {
      flush();
      out.push({ turnId: null, userId: id, childIds: [] });
      continue;
    }

    if (
      isHiddenTurnBoundary({
        role,
        hiddenPrompt: hiddenPromptFlags[i] ?? false,
        startsTurn: startsTurnFlags[i] ?? true
      })
    ) {
      flush();
      current = {
        turnId: id,
        userId: null,
        childIds: [],
        showWhenEmpty: role === UI_ROLE.automation && automationPromptFlags[i] === true
      };
      continue;
    }
    if (!visible.has(id)) continue;

    if (role === UI_ROLE.user || role === UI_ROLE.automation) {
      flush();
      current = {
        turnId: id,
        userId: id,
        childIds: [],
        showWhenEmpty: false
      };
    } else if (
      (role === UI_ROLE.status || role === UI_ROLE.error) &&
      current !== null &&
      current.turnId !== null &&
      current.turnId === nextDurableTurnIds[i]
    ) {
      current.childIds.push(id);
    } else if (role === UI_ROLE.status || role === UI_ROLE.error) {
      flush();
      out.push({ turnId: null, userId: null, childIds: [id] });
    } else {
      if (!current) {
        current = {
          turnId: null,
          userId: null,
          childIds: [],
          showWhenEmpty: false
        };
      }
      current.childIds.push(id);
    }
  }

  flush();
  return oneSegmentPerTurn(out);
}

function oneSegmentPerTurn(segments: MessageSegment[]): MessageSegment[] {
  const last = new Map<string, number>();
  segments.forEach((segment, index) => {
    if (segment.turnId !== null) last.set(segment.turnId, index);
  });
  if (last.size === segments.filter((segment) => segment.turnId !== null).length) return segments;
  const merged = new Map<string, MessageSegment>();
  for (const segment of segments) {
    if (segment.turnId === null) continue;
    const held = merged.get(segment.turnId);
    merged.set(
      segment.turnId,
      held === undefined
        ? segment
        : {
            turnId: segment.turnId,
            userId: held.userId ?? segment.userId,
            childIds: [...held.childIds, ...segment.childIds]
          }
    );
  }
  return segments.flatMap((segment, index) => {
    if (segment.turnId === null) return [segment];
    if (last.get(segment.turnId) !== index) return [];
    return [merged.get(segment.turnId) ?? segment];
  });
}

export function messageSegmentHasContent(
  segment: MessageSegment,
  display: ReadonlyMap<string, TranscriptDisplayMeta>,
  hosts: ReadonlySet<string> | null
): boolean {
  return (
    [segment.turnId, segment.userId].some((key) => key !== null && hosts?.has(key) === true) ||
    [segment.userId, segment.turnId, ...segment.childIds].some(
      (id) =>
        id !== null && (display.get(id)?.hasConversationContent || display.get(id)?.hasTraceContent)
    )
  );
}

export type MessageSegmentsSelector = (
  input: Parameters<typeof messageSegments>[0],
  presentation: {
    display: ReadonlyMap<string, TranscriptDisplayMeta>;
    activeTurnId: string | null;
    hosts: ReadonlySet<string> | null;
  }
) => ReturnType<typeof messageSegments>;

export function createMessageSegmentsSelector(): MessageSegmentsSelector {
  let previous: ReturnType<typeof messageSegments> = [];
  return (input, presentation) => {
    const byId = new Map(previous.map((segment) => [messageSegmentKey(segment), segment]));
    const segmented = messageSegments({
      ...input,
      correspondenceFlags: input.ids.map(
        (id) => presentation.display.get(id)?.isCorrespondence === true
      ),
      traceFlags: input.ids.map((id) => presentation.display.get(id)?.hasTraceContent === true)
    });
    const activeTurnId = presentation.activeTurnId;
    const withActiveShell =
      activeTurnId !== null &&
      input.turnIds?.includes(activeTurnId) === true &&
      !segmented.some((segment) => segment.turnId === activeTurnId)
        ? [...segmented, { turnId: activeTurnId, userId: null, childIds: [] }]
        : segmented;
    const next = withActiveShell
      .filter(
        (segment) =>
          (segment.turnId !== null && segment.turnId === presentation.activeTurnId) ||
          messageSegmentHasContent(segment, presentation.display, presentation.hosts)
      )
      .map((segment) => replaceEqualDeep(byId.get(messageSegmentKey(segment)), segment));
    if (
      next.length !== previous.length ||
      next.some((segment, index) => segment !== previous[index])
    ) {
      previous = next;
    }
    return previous;
  };
}
