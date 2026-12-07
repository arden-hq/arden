import {
  MESSAGE_CLOSURE,
  RUN_ACTIVITY_TARGET,
  isEphemeralChatEvent,
  isRunTerminalEvent,
  reduceRunActivity,
  type EphemeralChatEventType,
  type RunActivityProjection
} from "@arden-hq/protocol/chat"
import { SERVER_EVENT_TYPE, type ChatProjectionEvent } from "@arden-hq/protocol"
import { Buffer } from "node:buffer"
import type { SessionEventRecord } from "./model.js"

const T = SERVER_EVENT_TYPE
export const ACTIVE_PROJECTION = {
  ready: "ready",
  overflow: "overflow",
  terminal: "terminal"
} as const

type EphemeralEvent = Extract<ChatProjectionEvent, { readonly type: EphemeralChatEventType }>
type EphemeralRecord = SessionEventRecord & { readonly event: EphemeralEvent }
type RunActivityEvent = Extract<ChatProjectionEvent, { readonly type: typeof T.runActivity }>
type Retained = {
  readonly fromSequence: number
  readonly record: EphemeralRecord
  readonly bytes: number
  readonly deltaBytes: number
}
type Overflowed = {
  readonly activity?: RunActivityProjection
  readonly kind: typeof ACTIVE_PROJECTION.overflow
  readonly runId: string | undefined
  readonly throughSequence: number
  readonly transientsHeldUntilReasoningEnd?: {
    readonly records: ReadonlyArray<Retained>
    readonly bytes: number
    readonly reasoningMessageIds: ReadonlySet<string>
  }
}

export type ActiveProjectionState =
  | {
      readonly activity?: RunActivityProjection
      readonly kind: typeof ACTIVE_PROJECTION.ready
      readonly runId: string | undefined
      readonly records: ReadonlyArray<Retained>
      readonly bytes: number
    }
  | Overflowed
  | {
      readonly kind: typeof ACTIVE_PROJECTION.terminal
      readonly runId: string
      readonly throughSequence: number
    }

export const terminalEventRunId = (e: ChatProjectionEvent): string | undefined =>
  isRunTerminalEvent(e) ? e.run_id : undefined
export const terminalRunId = (r: SessionEventRecord): string | undefined =>
  terminalEventRunId(r.event)

const utf8Bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8")
const totalBytes = (rs: ReadonlyArray<Retained>): number => rs.reduce((n, c) => n + c.bytes, 0)
const deltaOf = (e: EphemeralEvent): string =>
  "delta" in e && typeof e.delta === "string" ? e.delta : ""
const retain = (record: EphemeralRecord): Retained => ({
  fromSequence: record.sequence,
  record,
  bytes: utf8Bytes(record.event),
  deltaBytes: utf8Bytes(deltaOf(record.event)) - 2
})
const callIdsOf = (e: RunActivityEvent): ReadonlyArray<string> | undefined =>
  e.target.kind === RUN_ACTIVITY_TARGET.calls ? e.target.tool_call_ids : undefined
const withCalls = (
  e: RunActivityEvent,
  tool_call_ids: ReadonlyArray<string>
): RunActivityEvent => ({
  ...e,
  target: { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids }
})
const asRunTarget = (e: RunActivityEvent): RunActivityEvent => ({
  ...e,
  target: { kind: RUN_ACTIVITY_TARGET.run }
})

const mergeDelta = <E extends Extract<EphemeralEvent, { readonly delta: string }>>(
  prev: Retained,
  curr: Retained,
  event: E,
  prevDelta: string
): Retained => {
  const [cEnd, cStart] = [prevDelta.charCodeAt(prevDelta.length - 1), event.delta.charCodeAt(0)]
  const saved =
    prevDelta.length > 0 &&
    event.delta.length > 0 &&
    cEnd >= 0xd800 &&
    cEnd <= 0xdbff &&
    cStart >= 0xdc00 &&
    cStart <= 0xdfff
      ? 8
      : 0
  return {
    fromSequence: prev.fromSequence,
    record: { ...curr.record, event: { ...event, delta: prevDelta + event.delta } },
    bytes: curr.bytes + prev.deltaBytes - saved,
    deltaBytes: prev.deltaBytes + curr.deltaBytes - saved
  }
}

const coalescedTransient = (prev: Retained | undefined, curr: Retained): Retained | undefined => {
  if (prev === undefined || prev.record.sequence + 1 !== curr.record.sequence) return undefined
  const [a, b] = [prev.record.event, curr.record.event]
  if (a.type !== b.type) return undefined
  switch (b.type) {
    case T.textMessageContent:
    case T.reasoningMessageContent:
      return a.type === b.type && a.message_id === b.message_id
        ? mergeDelta(prev, curr, b, a.delta)
        : undefined
    case T.toolCallArgs:
      return a.type === T.toolCallArgs &&
        a.tool_call_id === b.tool_call_id &&
        a.execution === b.execution
        ? mergeDelta(prev, curr, b, a.delta)
        : undefined
    case T.toolCallOutputDelta:
      return a.type === T.toolCallOutputDelta &&
        a.tool_call_id === b.tool_call_id &&
        a.execution === b.execution &&
        a.stream === b.stream
        ? mergeDelta(prev, curr, b, a.delta)
        : undefined
    case T.toolCallProgress:
      return a.type === T.toolCallProgress &&
        a.tool_call_id === b.tool_call_id &&
        a.execution === b.execution &&
        a.data === undefined &&
        b.data === undefined
        ? { ...curr, fromSequence: prev.fromSequence }
        : undefined
    case T.runActivity:
    case T.streamRetry:
    case T.inputTaken:
    case T.tokenUsage:
      return undefined
  }
}

const pruneSettled = (
  records: ReadonlyArray<Retained>,
  record: SessionEventRecord
): ReadonlyArray<Retained> => {
  const ev = record.event
  const replaced = ev.type === T.runActivity ? callIdsOf(ev) : undefined
  let settled = replaced
  if (ev.type === T.toolCallResult) settled = [ev.tool_call_id]
  else if (ev.type === T.modelResponseReset) settled = ev.tool_call_ids
  let promotedRunActivity: Retained | undefined
  const kept = records.flatMap((c) => {
    const ce = c.record.event
    if (ce.type !== T.runActivity) return [c]
    const calls = callIdsOf(ce)
    if (calls === undefined) return ev.type === T.runActivity ? [] : [c]
    if (settled === undefined) return [c]
    const ids = calls.filter((id) => !settled.includes(id))
    if (ids.length === 0) {
      if (
        ev.type === T.toolCallResult &&
        (promotedRunActivity === undefined ||
          c.record.sequence > promotedRunActivity.record.sequence)
      ) {
        promotedRunActivity = retain({ ...c.record, event: asRunTarget(ce) })
      }
      return []
    }
    return ids.length === calls.length ? [c] : [retain({ ...c.record, event: withCalls(ce, ids) })]
  })
  const newestRunActivitySeq = kept.reduce(
    (max, c) =>
      c.record.event.type === T.runActivity && callIdsOf(c.record.event) === undefined
        ? Math.max(max, c.record.sequence)
        : max,
    -1
  )
  const retained =
    promotedRunActivity === undefined || promotedRunActivity.record.sequence <= newestRunActivitySeq
      ? kept
      : [
          ...kept.filter(
            (c) => c.record.event.type !== T.runActivity || callIdsOf(c.record.event) !== undefined
          ),
          promotedRunActivity
        ]
  if (ev.type === T.textMessageEnd || ev.type === T.reasoningMessageEnd) {
    if (ev.closure.kind === MESSAGE_CLOSURE.abandoned) return retained
    const target = ev.type === T.textMessageEnd ? T.textMessageContent : T.reasoningMessageContent
    return retained.filter(
      (c) => c.record.event.type !== target || c.record.event.message_id !== ev.message_id
    )
  }
  if (ev.type === T.toolCallResult) {
    return retained.filter(
      (c) =>
        (c.record.event.type !== T.toolCallOutputDelta &&
          c.record.event.type !== T.toolCallProgress) ||
        c.record.event.tool_call_id !== ev.tool_call_id
    )
  }
  if (ev.type !== T.modelResponseReset) return retained
  const [msgIds, callIds] = [new Set(ev.message_ids), new Set(ev.tool_call_ids)]
  return retained.filter(({ record: { event: ce } }) => {
    switch (ce.type) {
      case T.textMessageContent:
      case T.reasoningMessageContent:
        return !msgIds.has(ce.message_id)
      case T.toolCallArgs:
      case T.toolCallOutputDelta:
      case T.toolCallProgress:
        return !callIds.has(ce.tool_call_id)
      case T.runActivity:
      case T.streamRetry:
      case T.inputTaken:
      case T.tokenUsage:
        return true
    }
  })
}

export const projectionBytes = (p: ActiveProjectionState | undefined): number => {
  if (p?.kind === ACTIVE_PROJECTION.ready) return p.bytes
  return p?.kind === ACTIVE_PROJECTION.overflow
    ? (p.transientsHeldUntilReasoningEnd?.bytes ?? 0)
    : 0
}

const recoverOverflow = (cur: Overflowed, rec: SessionEventRecord): ActiveProjectionState => {
  const throughSequence = Math.max(cur.throughSequence, rec.sequence)
  const held = cur.transientsHeldUntilReasoningEnd
  if (held === undefined) return { ...cur, throughSequence }
  const plain: Overflowed = { kind: ACTIVE_PROJECTION.overflow, runId: cur.runId, throughSequence }
  if (rec.event.type === T.reasoningMessageContent)
    return held.reasoningMessageIds.has(rec.event.message_id) ? { ...cur, throughSequence } : plain
  if (isEphemeralChatEvent(rec.event)) return plain
  const records = pruneSettled(held.records, rec)
  const bytes = totalBytes(records)
  const ids = new Set(held.reasoningMessageIds)
  if (
    rec.event.type === T.reasoningMessageEnd &&
    rec.event.closure.kind === MESSAGE_CLOSURE.complete
  )
    ids.delete(rec.event.message_id)
  else if (rec.event.type === T.modelResponseReset)
    for (const id of rec.event.message_ids) ids.delete(id)
  return ids.size === 0
    ? { kind: ACTIVE_PROJECTION.ready, runId: cur.runId, records, bytes }
    : {
        ...cur,
        throughSequence,
        transientsHeldUntilReasoningEnd: { records, bytes, reasoningMessageIds: ids }
      }
}

const canPruneSettled = (type: SessionEventRecord["event"]["type"]): boolean =>
  type === T.runActivity ||
  type === T.textMessageEnd ||
  type === T.reasoningMessageEnd ||
  type === T.toolCallResult ||
  type === T.modelResponseReset

const reduceProjection = (
  cur: ActiveProjectionState | undefined,
  rec: SessionEventRecord,
  cap: number,
  terminalSeq: number | undefined,
  allowCoalescing: boolean
): ActiveProjectionState | undefined => {
  if (rec.event.type === T.runStarted)
    return cur?.kind === ACTIVE_PROJECTION.terminal && cur.runId === rec.event.run_id
      ? cur
      : { kind: ACTIVE_PROJECTION.ready, runId: rec.event.run_id, records: [], bytes: 0 }
  if (cur?.kind === ACTIVE_PROJECTION.terminal) return cur
  const endedRunId = terminalRunId(rec)
  if (
    endedRunId !== undefined &&
    terminalSeq !== undefined &&
    terminalSeq >= rec.sequence &&
    (cur?.runId === undefined || cur.runId === endedRunId)
  )
    return { kind: ACTIVE_PROJECTION.terminal, runId: endedRunId, throughSequence: rec.sequence }
  if (cur?.kind === ACTIVE_PROJECTION.overflow) return recoverOverflow(cur, rec)
  if (!isEphemeralChatEvent(rec.event)) {
    if (cur === undefined) return undefined
    if (!canPruneSettled(rec.event.type)) return cur
    const records = pruneSettled(cur.records, rec)
    return { ...cur, records, bytes: totalBytes(records) }
  }
  const ready = cur ?? {
    kind: ACTIVE_PROJECTION.ready,
    runId: rec.runId ?? undefined,
    records: [],
    bytes: 0
  }
  if (ready.runId !== undefined && rec.runId != null && ready.runId !== rec.runId) return ready
  const prunable = canPruneSettled(rec.event.type)
  const pruned = prunable ? pruneSettled(ready.records, rec) : ready.records
  const prunedBytes = prunable ? totalBytes(pruned) : ready.bytes
  const prev = pruned.at(-1)
  const ret = retain({ ...rec, event: rec.event })
  const coal = allowCoalescing ? coalescedTransient(prev, ret) : undefined
  const records = coal === undefined ? [...pruned, ret] : [...pruned.slice(0, -1), coal]
  const bytes =
    coal === undefined ? prunedBytes + ret.bytes : prunedBytes - (prev?.bytes ?? 0) + coal.bytes
  if (bytes <= cap) return { ...ready, records, bytes }
  const overflow: Overflowed = {
    kind: ACTIVE_PROJECTION.overflow,
    runId: ready.runId,
    throughSequence: rec.sequence
  }
  if (rec.event.type !== T.reasoningMessageContent) return overflow
  const kept = records.filter(
    (c) =>
      c.record.event.type !== T.reasoningMessageContent ||
      c.record.event.message_id !== rec.event.message_id
  )
  const keptBytes = totalBytes(kept)
  return keptBytes > cap
    ? overflow
    : {
        ...overflow,
        transientsHeldUntilReasoningEnd: {
          records: kept,
          bytes: keptBytes,
          reasoningMessageIds: new Set([rec.event.message_id])
        }
      }
}

export const reduceActiveProjection = (
  current: ActiveProjectionState | undefined,
  record: SessionEventRecord,
  capacityBytes: number,
  terminalCheckpointSequence: number | undefined,
  allowCoalescing: boolean
): ActiveProjectionState | undefined => {
  if (record.event.type === T.runActivity) {
    if (record.event.run_id !== current?.runId) return current
    const callIds = callIdsOf(record.event)
    if (callIds !== undefined) {
      const activeIds = new Set(
        current?.kind === ACTIVE_PROJECTION.terminal
          ? []
          : current?.activity?.operations.map((o) => o.id)
      )
      const ids = callIds.filter((id) => activeIds.has(id))
      if (ids.length === 0 && activeIds.size > 0) return current
      record = {
        ...record,
        event: ids.length === 0 ? asRunTarget(record.event) : withCalls(record.event, ids)
      }
    }
  }
  if (current?.kind === ACTIVE_PROJECTION.terminal && record.sequence <= current.throughSequence)
    return current
  if (
    current?.kind !== ACTIVE_PROJECTION.terminal &&
    current?.activity !== undefined &&
    record.sequence <= current.activity.sequence
  )
    return current
  const next = reduceProjection(
    current,
    record,
    capacityBytes,
    terminalCheckpointSequence,
    allowCoalescing
  )
  if (next === undefined || next.kind === ACTIVE_PROJECTION.terminal) return next
  const prev = current?.kind === ACTIVE_PROJECTION.terminal ? undefined : current?.activity
  const seed =
    prev ??
    (next.runId === undefined
      ? undefined
      : { runId: next.runId, sequence: 0, purpose: null, operations: [] })
  const activity = reduceRunActivity(seed, {
    event: record.event,
    sequence: record.sequence,
    fromOtherRun: seed !== undefined && record.runId != null && record.runId !== seed.runId
  })
  return activity === undefined ? next : { ...next, activity }
}
