import type { RunEvent } from "@arden-hq/protocol/runs";
import { CHAT_PROJECTION_EVENT_TYPE } from "@/lib/protocolValues/chat";

export interface RunEventRow {
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly type: string;
  readonly tool: string | undefined;
  readonly count: number;
  readonly offsetMs: number;
  readonly first: RunEvent["event"];
}

const subjectOf = (event: RunEvent["event"]): string | undefined => {
  if ("tool_call_id" in event && typeof event.tool_call_id === "string") return event.tool_call_id;
  if ("message_id" in event && typeof event.message_id === "string") return event.message_id;
  return undefined;
};

const toolOf = (event: RunEvent["event"]): string | undefined => {
  if (event.type === CHAT_PROJECTION_EVENT_TYPE.TOOL_CALL_START) return event.tool_call_name;
  if (event.type === CHAT_PROJECTION_EVENT_TYPE.TOOL_CALL_RESULT) return event.name;
  return undefined;
};

export function runEventRows(events: ReadonlyArray<RunEvent>, startedAt: string): RunEventRow[] {
  const start = Date.parse(startedAt);
  const rows: RunEventRow[] = [];
  const toolNames = new Map<string, string>();
  let previousSubject: string | undefined;
  for (const record of events) {
    const { event } = record;
    const subject = subjectOf(event);
    const named = toolOf(event);
    if (named !== undefined && subject !== undefined) toolNames.set(subject, named);
    const last = rows.at(-1);
    if (last !== undefined && last.type === event.type && previousSubject === subject) {
      rows[rows.length - 1] = { ...last, lastSequence: record.sequence, count: last.count + 1 };
      continue;
    }
    previousSubject = subject;
    rows.push({
      firstSequence: record.sequence,
      lastSequence: record.sequence,
      type: event.type,
      tool: named ?? (subject === undefined ? undefined : toolNames.get(subject)),
      count: 1,
      offsetMs: Math.max(0, Date.parse(record.created_at) - start),
      first: event
    });
  }
  return rows;
}
