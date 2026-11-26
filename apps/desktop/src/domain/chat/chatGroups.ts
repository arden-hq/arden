import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import type { InteractionSender } from "@arden-hq/protocol/chat";

const CHAT_GROUP_WINDOW_MS = 5 * 60_000;
// How long after a turn ends a turn that continues its work still joins it.
const CHAT_CONTINUES_WINDOW_MS = 15 * 60_000;

export interface ChatGroupMark {
  readonly runId: string | null;
  readonly continues: boolean;
  readonly turnId: string | null;
  readonly at: number | null;
  readonly until: number | null;
}

export function startedGroupMark(started: {
  readonly runId: string | null;
  readonly turnId: string | null;
  readonly at: number | null;
}): ChatGroupMark {
  return { ...started, until: null, continues: false };
}

export function equalChatGroupMarks(
  left: ChatGroupMark | null | undefined,
  right: ChatGroupMark | null | undefined
): boolean {
  return (
    (left?.turnId ?? null) === (right?.turnId ?? null) &&
    (left?.runId ?? null) === (right?.runId ?? null) &&
    (left?.at ?? null) === (right?.at ?? null) &&
    (left?.until ?? null) === (right?.until ?? null) &&
    (left?.continues ?? false) === (right?.continues ?? false)
  );
}

export function sameChatGroup(
  above: ChatGroupMark | null | undefined,
  below: ChatGroupMark | null | undefined
): boolean {
  if (above == null || below == null) return true;
  if (below.continues && below.turnId !== above.turnId) {
    // A turn that continues earlier work joins it only while it is recent: a
    // reply that arrives days later is a new block. Unknown times still join.
    const ended = above.until ?? above.at;
    return ended === null || below.at === null || below.at - ended <= CHAT_CONTINUES_WINDOW_MS;
  }
  if (above.runId !== null && below.runId !== null) return above.runId === below.runId;
  if (above.turnId !== null && below.turnId !== null) {
    if (above.turnId !== below.turnId) return false;
    const ended = above.until ?? null;
    return ended === null || below.at === null || below.at <= ended;
  }
  if (above.at === null || below.at === null) return false;
  return Math.abs(below.at - above.at) <= CHAT_GROUP_WINDOW_MS;
}

export function joinsChatSurfaces(
  aboveRole: "user" | "agent" | "system",
  belowRole: "user" | "agent" | "system",
  above: ChatGroupMark | null | undefined,
  below: ChatGroupMark | null | undefined
): boolean {
  return (aboveRole === "user") === (belowRole === "user") && sameChatGroup(above, below);
}

export function chatGroupAttributes(
  mark: ChatGroupMark
): Record<`data-group-${string}`, string | number> {
  const out: Record<`data-group-${string}`, string | number> = {};
  if (mark.turnId !== null) out["data-group-turn"] = mark.turnId;
  if (mark.runId !== null) out["data-group-run"] = mark.runId;
  if (mark.at !== null) out["data-group-at"] = mark.at;
  if (mark.until !== null) out["data-group-until"] = mark.until;
  if (mark.continues) out["data-group-continues"] = "";
  return out;
}

export function readChatGroupMark(element: Element): ChatGroupMark | null {
  const host = element.closest<HTMLElement>("[data-group-turn], [data-group-run]");
  if (host === null) return null;
  const number = (value: string | undefined) => {
    const parsed = value === undefined ? Number.NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    runId: host.dataset.groupRun ?? null,
    turnId: host.dataset.groupTurn ?? null,
    at: number(host.dataset.groupAt),
    until: number(host.dataset.groupUntil),
    continues: host.dataset.groupContinues !== undefined
  };
}

/** A turn Arden opened to go on with work: an answer, a report, or an agent's message. */
export function continuesArdenWork(opener: {
  readonly question_answer: unknown;
  readonly agent_result: unknown;
  readonly sender: InteractionSender | null;
}): boolean {
  return (
    opener.question_answer !== undefined ||
    opener.agent_result !== undefined ||
    opener.sender?.from.source === INTERACTION_SOURCE.agent
  );
}
