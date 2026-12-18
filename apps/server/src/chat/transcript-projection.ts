import {
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  FORWARDED_FROM,
  FROM_CHAT,
  QUESTION_ANSWER_ROW,
  REACTION_SENDER_ID,
  REASONING_ROW,
  STEER_STAMP,
  TEXT_PHASE,
  TOOL_CALL_RESULT,
  TOOL_CALL_STARTED,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  TOOL_DURATION,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE,
  TRANSCRIPT_ROLE,
  UPDATE_ROW,
  type HistoryMessage,
  type HistoryToolCall,
  type InteractionSender,
  type OutputTextPhase,
  type TranscriptActivityItem,
  type TranscriptActivityRow,
  type TranscriptAutomationRow,
  type TranscriptRow,
  type TranscriptTodoList,
  type TranscriptTurnMeta,
  type TranscriptUserRow,
  type TurnShell
} from "@arden-hq/protocol/chat"
import { TOOL_DISPLAY_TRAIL } from "@arden-hq/protocol/tools"
import {
  CHAT_ORIGIN,
  WORK_MESSAGE_SENDER,
  actionCallView,
  isAgentInstruction,
  isInternalWorkMessage,
  parseCallArgs
} from "@arden-hq/protocol/views"
import { isRecord } from "@arden-hq/std/json"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Option } from "effect"
import {
  decodeHistoryResultFields,
  formatCallTarget,
  mergeSourceRefs,
  normalizeSourceRefs,
  projectToolCallArguments,
  semanticKindOf,
  serverToolFacts
} from "./transcript-extensions.js"

interface SourcePosition {
  readonly sourceIndex: number
  readonly sourcePartIndex: number | null
}
interface CallSource extends SourcePosition {
  readonly sourceMessageId: string
}
interface RowSourceMeta {
  readonly turnId: string | null
  readonly sourceIndex: number | null
  readonly sourcePartIndex: number | null
  readonly sourceMessageId: string | null
  readonly turn: TranscriptTurnMeta | null
}
interface TranscriptBuilder {
  rows: Array<TranscriptRow>
  rowIndexById: Map<string, number>
  activityItemIndex: Map<string, string>
  activeActivityId: string | null
  activeAssistantId: string | null
  turnOwnerId: string | null
  callSources: Map<string, CallSource>
}

export const UNKNOWN_AUTHORITY = { known: false } as const
const EMPTY_EXTENSION_FIELDS = {
  capabilityProposal: null,
  navigationRequest: null,
  chatSent: null,
  changeEvidence: null,
  approval: null,
  mailSent: null,
  mailDraft: null,
  computerStep: null,
  automationCreated: null,
  cardPayment: null,
  codeModeCalls: null,
  codeModeTrace: null
} as const

const baseTurnMeta = (
  startedAt: number,
  endedAt: number | null,
  durationMs: number | null
): TranscriptTurnMeta => ({
  startedAt,
  endedAt,
  durationMs,
  hasWork: false,
  hasToolWork: true,
  toolCalls: [],
  workBefore: UNKNOWN_AUTHORITY
})
export const rowMeta = (
  id: string,
  content: string,
  source: RowSourceMeta
): RowSourceMeta & {
  readonly id: string
  readonly content: string
  readonly suppressEntryMotion: boolean
} => ({
  id,
  content,
  ...source,
  suppressEntryMotion: true
})
export const userTranscriptRow = (
  id: string,
  content: string,
  source: RowSourceMeta,
  patch: Partial<TranscriptUserRow> = {}
): TranscriptUserRow => ({
  ...rowMeta(id, content, source),
  role: TRANSCRIPT_ROLE.user,
  replyTo: null,
  sentFrom: null,
  images: [],
  sender: null,
  startsTurn: true,
  agentResult: null,
  communication: null,
  update: null,
  questionAnswerId: null,
  continuesWork: false,
  connection: null,
  fromChat: null,
  forwardedFrom: null,
  turnShell: false,
  reactions: [],
  ...patch
})
const automationTranscriptRow = (
  id: string,
  source: RowSourceMeta,
  auto: {
    readonly task_id: string
    readonly name: string
    readonly prompt: string
    readonly context_mode: "fresh" | "continue" | "fork"
  },
  promptFields: Pick<
    TranscriptAutomationRow,
    "replyTo" | "sentFrom" | "images" | "sender" | "startsTurn"
  >
): TranscriptAutomationRow => ({
  ...rowMeta(id, auto.prompt, source),
  ...promptFields,
  role: TRANSCRIPT_ROLE.automation,
  automation: {
    taskId: auto.task_id,
    name: auto.name,
    prompt: auto.prompt,
    contextMode: auto.context_mode
  }
})
export const epochMs = (value: string | undefined): number =>
  !value
    ? 0
    : Option.match(DateTime.make(value), { onNone: () => 0, onSome: DateTime.toEpochMillis })
const compareOpt = (a: number | null, b: number | null): number => {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  return a - b
}
const posBefore = (a: SourcePosition, b: SourcePosition): boolean =>
  a.sourceIndex !== b.sourceIndex
    ? a.sourceIndex < b.sourceIndex
    : compareOpt(a.sourcePartIndex, b.sourcePartIndex) < 0
export const compareProjectedItems = (
  left: Pick<TranscriptRow, "sourceIndex" | "sourcePartIndex">,
  right: Pick<TranscriptRow, "sourceIndex" | "sourcePartIndex">
): number => {
  const a = left.sourceIndex ?? Number.MAX_SAFE_INTEGER
  const b = right.sourceIndex ?? Number.MAX_SAFE_INTEGER
  return a !== b ? a - b : compareOpt(left.sourcePartIndex, right.sourcePartIndex)
}

function senderOf(
  row: Extract<HistoryMessage, { readonly role: typeof ROLE.interaction }>
): InteractionSender {
  const parties = { from: row.from, to: row.to, preview: row.preview, caused_by: row.caused_by }
  return row.kind === INTERACTION_KIND.completion
    ? { ...parties, kind: row.kind, outcome: row.outcome }
    : { ...parties, kind: row.kind }
}

function isInternalWorkRow(row: TranscriptRow): boolean {
  if (row.role !== TRANSCRIPT_ROLE.user || row.sender === null) return false
  const origin =
    row.fromChat === null
      ? { kind: CHAT_ORIGIN.direct }
      : { kind: CHAT_ORIGIN.fromChat, sessionRef: row.fromChat.sessionRef }
  return isInternalWorkMessage({
    role: ROLE.interaction,
    forwarded: row.forwardedFrom !== null,
    carriesWork: row.communication !== null || row.update !== null || row.agentResult !== null,
    sender: { kind: WORK_MESSAGE_SENDER.attributed, sender: row.sender, origin }
  })
}

function bringsNothingToDraw(row: TranscriptUserRow): boolean {
  if (row.communication !== null || row.update !== null) return true
  if (row.sender === null) {
    const steeredAnswer = row.startsTurn === false ? row.questionAnswerId : null
    return row.turnShell || (row.questionAnswerId !== null && steeredAnswer === null)
  }
  const src = row.sender.from.source
  const draws =
    src === INTERACTION_SOURCE.agent ||
    (src === INTERACTION_SOURCE.workflow && row.sender.kind !== INTERACTION_KIND.assignment)
  return !(row.agentResult || row.fromChat || row.forwardedFrom || row.connection || draws)
}

export const isActivityContinuationRow = (row: TranscriptRow): boolean =>
  (row.role === TRANSCRIPT_ROLE.assistant && row.content.trim().length === 0) ||
  row.role === TRANSCRIPT_ROLE.todo ||
  (row.role === TRANSCRIPT_ROLE.automation && row.startsTurn === false)

export function newestHistoryActivity(
  items: ReadonlyArray<TranscriptRow>,
  turnId: string | null
): { readonly index: number; readonly row: TranscriptActivityRow } | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (!item || (turnId !== null && item.turnId !== turnId)) continue
    if (isActivityContinuationRow(item) || isInternalWorkRow(item)) continue
    return item.role === TRANSCRIPT_ROLE.activity ? { index: i, row: item } : null
  }
  return null
}

export function turnBoundariesFromRows(
  rows: ReadonlyArray<TranscriptRow>,
  turnId: string
): ReadonlyArray<SourcePosition> {
  return rows.flatMap((row) => {
    if (row.turnId !== turnId || row.sourceIndex === null) return []
    if (row.role === TRANSCRIPT_ROLE.activity || row.role === TRANSCRIPT_ROLE.reasoning) return []
    if (row.role === TRANSCRIPT_ROLE.user && bringsNothingToDraw(row)) return []
    return [{ sourceIndex: row.sourceIndex, sourcePartIndex: row.sourcePartIndex }]
  })
}

function setRow(builder: TranscriptBuilder, row: TranscriptRow): void {
  const idx = builder.rowIndexById.get(row.id)
  if (idx === undefined) {
    builder.rowIndexById.set(row.id, builder.rows.length)
    builder.rows.push(row)
  } else builder.rows[idx] = row
}

function insertRowBefore(
  builder: TranscriptBuilder,
  row: TranscriptRow,
  beforeId: string | null
): void {
  if (builder.rowIndexById.has(row.id)) return setRow(builder, row)
  const at = beforeId === null ? undefined : builder.rowIndexById.get(beforeId)
  if (at === undefined) return setRow(builder, row)
  builder.rows.splice(at, 0, row)
  builder.rowIndexById = new Map(builder.rows.map((item, idx) => [item.id, idx] as const))
}

function endActivity(builder: TranscriptBuilder): void {
  const index =
    builder.activeActivityId === null
      ? undefined
      : builder.rowIndexById.get(builder.activeActivityId)
  builder.activeActivityId = null
  const row = index === undefined ? undefined : builder.rows[index]
  if (index === undefined || row?.role !== TRANSCRIPT_ROLE.activity) return
  builder.rows[index] = {
    ...row,
    activity: {
      label: "Called",
      done: true,
      items: row.activity.items.map((it) =>
        it.status === "ongoing" ? { ...it, status: "executed" } : it
      )
    }
  }
}

function activityInsertAnchor(builder: TranscriptBuilder): string | null {
  let assistantId = builder.activeAssistantId
  if (
    assistantId === null ||
    builder.rows[builder.rowIndexById.get(assistantId) ?? -1]?.role !== TRANSCRIPT_ROLE.assistant
  )
    assistantId = builder.rows.findLast((row) => row.role === TRANSCRIPT_ROLE.assistant)?.id ?? null
  const at = assistantId === null ? undefined : builder.rowIndexById.get(assistantId)
  const msg = at === undefined ? undefined : builder.rows[at]
  if (msg?.role !== TRANSCRIPT_ROLE.assistant || msg.content.trim().length !== 0) return null
  for (let i = builder.rows.length - 1; i > (at as number); i -= 1) {
    const c = builder.rows[i]
    if (
      c &&
      ((c.role === TRANSCRIPT_ROLE.user && !isInternalWorkRow(c) && !bringsNothingToDraw(c)) ||
        c.role === TRANSCRIPT_ROLE.automation)
    )
      return null
  }
  builder.activeAssistantId = assistantId
  return assistantId
}

function buildActivityItem(
  call: HistoryToolCall,
  result: Extract<HistoryMessage, { readonly role: typeof ROLE.tool }> | null,
  stampedAt: number,
  compactMessage: boolean,
  waitingToolCallIds: ReadonlySet<string>,
  historyAddress: { readonly sessionId: string; readonly turnId: string } | null
): TranscriptActivityItem {
  const itemId = call.execution === TOOL_EXECUTION.provider ? `provider:${call.id}` : call.id
  const runtimeResult = call.execution === TOOL_EXECUTION.provider ? null : result
  const data = runtimeResult?.data ?? call.data ?? { kind: TOOL_DATA.none }
  const action = actionCallView(
    call.name,
    call.id,
    data.kind === TOOL_DATA.attached ? data.value : undefined
  )
  const displayed =
    action === undefined
      ? call
      : {
          ...call,
          id: action.tool_call_id,
          name: action.name,
          display_name: action.display_name,
          arguments: JSON.stringify(parseCallArgs(call.arguments)?.["input"] ?? {})
        }
  const projected = projectToolCallArguments(
    displayed.arguments,
    call.title.kind === TOOL_TITLE.titled ? call.title.text : null
  )
  let startedAt: number | null = stampedAt
  if (call.started.kind === TOOL_CALL_STARTED.at) startedAt = call.started.at
  else if (call.started.kind === TOOL_CALL_STARTED.unrecorded) startedAt = null
  const resultText =
    runtimeResult?.content ??
    (call.result.kind === TOOL_CALL_RESULT.shown ? call.result.text : undefined)
  const hasResult = resultText !== undefined || data.kind !== TOOL_DATA.none
  const callStatus = call.status.kind === TOOL_CALL_STATUS.settled ? call.status : undefined
  const settled =
    runtimeResult?.status.kind === TOOL_CALL_STATUS.settled ? runtimeResult.status : callStatus
  const duration =
    callStatus?.duration.kind === TOOL_DURATION.timed ? callStatus.duration : settled?.duration
  const ext = hasResult
    ? decodeHistoryResultFields({ call: displayed, result: runtimeResult })
    : undefined
  const semanticKind = ext?.semanticKind ?? semanticKindOf(displayed.kind, displayed.name)
  const retry = settled?.retry ?? TOOL_RETRY.unstated
  const rawRefs =
    hasResult && data.kind === TOOL_DATA.attached
      ? normalizeSourceRefs(data.value["source_refs"])
      : []
  const { childAgent, semanticKind: _extSemanticKind, ...extFields } = ext ?? {}
  const base = {
    ...EMPTY_EXTENSION_FIELDS,
    ...extFields,
    id: itemId,
    presentation:
      call.presentation === TOOL_PRESENTATION.conversation ||
      call.presentation === TOOL_PRESENTATION.status
        ? call.presentation
        : null,
    toolCallId: displayed.id,
    toolExecution: call.execution,
    kind: displayed.name,
    displayName: displayed.display_name,
    displayTitle: projected.displayTitle,
    icon: call.icon.kind === TOOL_ICON.icon ? call.icon.name : null,
    noun: call.noun.kind === TOOL_NOUN.noun ? call.noun.text : null,
    source: call.source.kind === TOOL_SOURCE.source ? call.source.name : null,
    target: formatCallTarget(
      displayed.name,
      projected.args || "{}",
      displayed.display_name || undefined
    ),
    args: projected.args,
    result: hasResult ? (resultText ?? "") : null,
    preview: null,
    compact: compactMessage || runtimeResult?.compact === true ? true : null,
    historyAddress: historyAddress ? { ...historyAddress, toolCallId: call.id } : null,
    liveOutput: null,
    liveOutputTruncated: null,
    status: hasResult ? ("executed" as const) : ("ongoing" as const),
    waiting: !hasResult && waitingToolCallIds.has(call.id) ? true : null,
    startedAt,
    runId: null,
    parentToolId: call.parent.kind === TOOL_PARENT.child ? call.parent.parent_id : null,
    error: hasResult && (settled?.is_error ?? false) ? true : null,
    retryable: hasResult && retry !== TOOL_RETRY.unstated ? retry === TOOL_RETRY.retryable : null,
    durationMs:
      hasResult && duration?.kind === TOOL_DURATION.timed && duration.ms > 0 ? duration.ms : null,
    sourceRefs: ext ? mergeSourceRefs(rawRefs, ext.sourceRefs) : []
  }
  if (semanticKind === "agent")
    return { ...base, semanticKind: "agent", childAgent: childAgent ?? null, taskStatus: null }
  return semanticKind === "code"
    ? { ...base, semanticKind: "code" }
    : { ...base, semanticKind: null }
}

function appendActivityItem(
  builder: TranscriptBuilder,
  item: TranscriptActivityItem,
  source: RowSourceMeta & { readonly turnId: string; readonly sourceMessageId: string }
): void {
  const existingIdx = builder.rowIndexById.get(builder.activityItemIndex.get(item.id) ?? "")
  const existingRow = existingIdx === undefined ? undefined : builder.rows[existingIdx]
  if (existingIdx !== undefined && existingRow?.role === TRANSCRIPT_ROLE.activity) {
    builder.rows[existingIdx] = {
      ...existingRow,
      activity: {
        ...existingRow.activity,
        items: existingRow.activity.items.map((c) => (c.id === item.id ? item : c))
      }
    }
    return
  }
  let activeId =
    builder.activeActivityId &&
    builder.rows[builder.rowIndexById.get(builder.activeActivityId) ?? -1]?.role ===
      TRANSCRIPT_ROLE.activity
      ? builder.activeActivityId
      : null
  if (activeId === null) {
    for (let i = builder.rows.length - 1; i >= 0; i -= 1) {
      const row = builder.rows[i]
      if (!row) continue
      if (row.role === TRANSCRIPT_ROLE.activity) {
        activeId = row.id
        break
      }
      if (!isActivityContinuationRow(row)) break
    }
  }
  const targetIdx = activeId === null ? undefined : builder.rowIndexById.get(activeId)
  const target = targetIdx === undefined ? undefined : builder.rows[targetIdx]
  if (activeId !== null && targetIdx !== undefined && target?.role === TRANSCRIPT_ROLE.activity) {
    builder.rows[targetIdx] = {
      ...target,
      activity: { ...target.activity, items: [...target.activity.items, item] }
    }
    builder.activityItemIndex.set(item.id, activeId)
    builder.activeActivityId = activeId
    return
  }
  const groupId = `activity:${item.id}`
  insertRowBefore(
    builder,
    {
      ...rowMeta(groupId, "", {
        ...source,
        sourceMessageId: builder.activeAssistantId ?? source.sourceMessageId,
        turn: null
      }),
      role: TRANSCRIPT_ROLE.activity,
      activity: { items: [item], label: "Calling", done: false }
    },
    activityInsertAnchor(builder)
  )
  builder.activityItemIndex.set(item.id, groupId)
  builder.activeActivityId = groupId
}

function appendTodoToolCall(
  builder: TranscriptBuilder,
  call: HistoryToolCall,
  source: RowSourceMeta
): void {
  const parsed = parseCallArgs(call.arguments)
  const items = Array.isArray(parsed?.["items"])
    ? parsed["items"].flatMap((it): TranscriptTodoList["items"] => {
        if (!isRecord(it) || typeof it["content"] !== "string" || !it["content"].trim()) return []
        const st = it["status"]
        return st === "pending" || st === "in_progress" || st === "completed"
          ? [{ content: it["content"], status: st }]
          : []
      })
    : []
  if (items.length === 0) return
  insertRowBefore(
    builder,
    {
      ...rowMeta(`todo:${call.id}`, "", { ...source, turn: null }),
      role: TRANSCRIPT_ROLE.todo,
      todo: {
        items,
        explanation: typeof parsed?.["explanation"] === "string" ? parsed["explanation"] : null
      }
    },
    activityInsertAnchor(builder)
  )
}

function splitAtBoundaries(
  rows: Array<TranscriptRow>,
  boundaries: ReadonlyArray<SourcePosition>,
  callSources: ReadonlyMap<string, CallSource>
): Array<TranscriptRow> {
  if (boundaries.length === 0) return rows
  return rows.flatMap((message): ReadonlyArray<TranscriptRow> => {
    if (message.role !== TRANSCRIPT_ROLE.activity) return [message]
    const groups: Array<{
      readonly source: CallSource | undefined
      readonly items: Array<TranscriptActivityItem>
    }> = []
    let last: SourcePosition | undefined
    for (const item of message.activity.items) {
      const source = item.parentToolId ? undefined : callSources.get(item.id)
      const current = groups.at(-1)
      const prev = last
      const crosses =
        source !== undefined &&
        prev !== undefined &&
        boundaries.some((row) => posBefore(prev, row) && posBefore(row, source))
      if (current === undefined || crosses) groups.push({ source, items: [item] })
      else current.items.push(item)
      if (source !== undefined) last = source
    }
    return groups.map((g, i): TranscriptRow => {
      const activity = { ...message.activity, items: g.items }
      const first = g.items[0]
      return i === 0 || !g.source || !first
        ? { ...message, activity }
        : {
            ...message,
            id: `activity:${first.id}`,
            sourceIndex: g.source.sourceIndex,
            sourcePartIndex: g.source.sourcePartIndex,
            sourceMessageId: g.source.sourceMessageId,
            activity
          }
    })
  })
}

function projectUserOrInteractionRow(
  builder: TranscriptBuilder,
  msg: Extract<HistoryMessage, { readonly role: typeof ROLE.user | typeof ROLE.interaction }>,
  stampedAt: number,
  replyTo: TranscriptUserRow["replyTo"]
): void {
  const startsTurn = msg.turn_id === msg.message_id
  const sender = msg.role === ROLE.interaction ? senderOf(msg) : null
  const questionAnswerId =
    msg.role === ROLE.user && msg.question_answer.kind === QUESTION_ANSWER_ROW.answer
      ? msg.question_answer.question_id
      : null
  const forwarded = msg.forwarded_from.kind === FORWARDED_FROM.forwarded ? msg.forwarded_from : null
  const handed =
    msg.role === ROLE.interaction && msg.from_chat.kind === FROM_CHAT.handedOver
      ? msg.from_chat
      : null
  const reported =
    msg.role === ROLE.interaction && msg.agent_result.kind === AGENT_RESULT_ROW.report
      ? msg.agent_result.result
      : null
  const connection =
    msg.role === ROLE.interaction && msg.connection.kind === CONNECTION_ROW.answered
      ? msg.connection.arrival
      : null
  if (
    msg.role === ROLE.user ||
    startsTurn ||
    handed !== null ||
    forwarded !== null ||
    connection !== null ||
    isAgentInstruction(sender ?? undefined, undefined)
  ) {
    endActivity(builder)
    builder.activeAssistantId = null
  }
  const appliedAt = msg.applied.kind === STEER_STAMP.stamped ? epochMs(msg.applied.at) : undefined
  const steerStart = appliedAt ?? stampedAt
  let turn: TranscriptTurnMeta | null = null
  if (startsTurn) turn = baseTurnMeta(stampedAt, stampedAt, null)
  else if (steerStart) turn = baseTurnMeta(steerStart, null, null)
  const promptFields = {
    replyTo,
    sentFrom:
      msg.role === ROLE.user && msg.sent_from.kind === "surface" ? msg.sent_from.surface : null,
    images:
      msg.role === ROLE.user
        ? msg.images.map((i) => ({ mediaType: i.media_type, data: i.data }))
        : [],
    sender,
    startsTurn
  }
  const meta = {
    turnId: msg.turn_id,
    sourceIndex: msg.seq,
    sourcePartIndex: null,
    sourceMessageId: msg.message_id,
    turn
  }
  const auto =
    msg.role === ROLE.interaction && msg.automation.kind === AUTOMATION_ROW.automation
      ? msg.automation
      : null
  setRow(
    builder,
    auto
      ? automationTranscriptRow(msg.message_id, meta, auto, promptFields)
      : userTranscriptRow(msg.message_id, msg.content, meta, {
          ...promptFields,
          questionAnswerId,
          continuesWork:
            startsTurn &&
            (questionAnswerId !== null ||
              reported !== null ||
              sender?.from.source === INTERACTION_SOURCE.agent ||
              sender?.from.source === INTERACTION_SOURCE.tool),
          connection,
          forwardedFrom: forwarded
            ? {
                sessionId: forwarded.session_id,
                sessionRef: forwarded.session_ref,
                messageId: forwarded.message_id
              }
            : null,
          fromChat: handed
            ? { sessionId: handed.session_id, sessionRef: handed.session_ref }
            : null,
          agentResult: reported,
          communication:
            msg.role === ROLE.interaction && msg.communication.kind === COMMUNICATION_ROW.letter
              ? msg.communication.envelope
              : null,
          update:
            msg.role === ROLE.interaction && msg.update.kind === UPDATE_ROW.update
              ? msg.update.update
              : null,
          ...(msg.role === ROLE.user ? { reactions: msg.reactions } : {})
        })
  )
  if (startsTurn) builder.turnOwnerId = stampedAt ? msg.message_id : null
}

export function projectMessagesToRows(
  messages: ReadonlyArray<HistoryMessage>,
  options: {
    readonly activeRunId?: string | null
    readonly activeTurnId?: string | null
    readonly isNewestPage?: boolean
    readonly turnShells?: ReadonlyArray<TurnShell>
    readonly boundaries?: ReadonlyArray<SourcePosition>
    readonly waitingToolCallIds?: ReadonlySet<string>
    readonly sessionIdForHistoryAddress?: string | null
  } = {}
): Array<TranscriptRow> {
  const activeRunId = options.activeRunId ?? null
  const activeTurnId = options.activeTurnId ?? null
  const isNewestPage = options.isNewestPage ?? false
  const turnShells = options.turnShells ?? []
  const boundaries = options.boundaries ?? []
  const waitingToolCallIds = options.waitingToolCallIds ?? new Set<string>()
  const sessionIdForHistoryAddress = options.sessionIdForHistoryAddress ?? null

  const resultsById = new Map(
    messages
      .filter(
        (m): m is Extract<HistoryMessage, { readonly role: typeof ROLE.tool }> =>
          m.role === ROLE.tool && Boolean(m.tool_call_id)
      )
      .map((m) => [m.tool_call_id, m] as const)
  )
  const builder: TranscriptBuilder = {
    rows: [],
    rowIndexById: new Map(),
    activityItemIndex: new Map(),
    activeActivityId: null,
    activeAssistantId: null,
    turnOwnerId: null,
    callSources: new Map()
  }

  for (const msg of messages) {
    const sourceIndex = msg.seq
    const sourceMessageId = msg.message_id
    const stampedAt = epochMs(msg.created_at)
    const turnId = msg.turn_id
    const replyTo =
      msg.reply_to.length === 0
        ? null
        : msg.reply_to.map((q) => ({ messageId: q.message_id, role: q.role, content: q.content }))

    if (msg.role === ROLE.assistant && msg.automation.kind === AUTOMATION_ROW.automation) {
      endActivity(builder)
      builder.activeAssistantId = null
      const id = `automation:${msg.message_id}`
      setRow(
        builder,
        automationTranscriptRow(
          id,
          {
            turnId,
            sourceIndex,
            sourcePartIndex: null,
            sourceMessageId,
            turn: baseTurnMeta(stampedAt, stampedAt, null)
          },
          msg.automation,
          { replyTo: null, sentFrom: null, images: [], sender: null, startsTurn: true }
        )
      )
      builder.turnOwnerId = stampedAt ? id : null
    }

    if (msg.role !== ROLE.user && msg.role !== ROLE.interaction && builder.turnOwnerId !== null) {
      const idx = builder.rowIndexById.get(builder.turnOwnerId)
      const owner = idx === undefined ? undefined : builder.rows[idx]
      if (
        idx !== undefined &&
        owner?.turn &&
        owner.turnId === turnId &&
        stampedAt > owner.turn.startedAt
      )
        builder.rows[idx] = {
          ...owner,
          turn: baseTurnMeta(owner.turn.startedAt, stampedAt, stampedAt - owner.turn.startedAt)
        }
    }

    if (msg.role === ROLE.user || msg.role === ROLE.interaction) {
      if (
        msg.role === ROLE.interaction &&
        msg.from.source === INTERACTION_SOURCE.harness &&
        msg.from.id === REACTION_SENDER_ID
      )
        continue
      projectUserOrInteractionRow(builder, msg, stampedAt, replyTo)
      continue
    }
    if (msg.role !== ROLE.assistant) continue

    let [reasoningCount, textCount] = [0, 0]
    const appendReasoning = (text: string, sourcePartIndex: number | null) => {
      if (!text.trim()) return
      reasoningCount += 1
      const id =
        reasoningCount === 1
          ? `${msg.message_id}-reasoning`
          : `${msg.message_id}-reasoning-${reasoningCount}`
      endActivity(builder)
      insertRowBefore(
        builder,
        {
          ...rowMeta(id, text, {
            turnId,
            sourceIndex,
            sourcePartIndex,
            sourceMessageId: builder.activeAssistantId ?? sourceMessageId,
            turn: null
          }),
          role: TRANSCRIPT_ROLE.reasoning
        },
        activityInsertAnchor(builder)
      )
    }
    const appendText = (
      text: string,
      ownsStableId: boolean,
      holdsReactions: boolean,
      phase: OutputTextPhase | undefined,
      sourcePartIndex: number | null
    ) => {
      if (!text.trim()) return
      textCount += 1
      const id = ownsStableId ? msg.message_id : `${msg.message_id}-text-${textCount}`
      builder.activeAssistantId = id
      endActivity(builder)
      setRow(builder, {
        ...rowMeta(id, text, {
          turnId,
          sourceIndex,
          sourcePartIndex,
          sourceMessageId: id,
          turn: stampedAt ? baseTurnMeta(stampedAt, stampedAt, null) : null
        }),
        role: TRANSCRIPT_ROLE.assistant,
        replyTo: ownsStableId ? replyTo : null,
        assistantPhase: phase !== undefined && phase !== TEXT_PHASE.unmarked ? phase : null,
        replacesAnswer: false,
        beingFixed: false,
        reactionMessageId: sourceMessageId,
        reactions: holdsReactions ? msg.reactions : [],
        singleBubble: msg.single_bubble
      })
    }
    const appendToolCall = (call: HistoryToolCall, sourcePartIndex: number | null) => {
      const trail = serverToolFacts(call.name).trail
      if (trail === TOOL_DISPLAY_TRAIL.hidden) return
      const source = { turnId, sourceIndex, sourcePartIndex, sourceMessageId, turn: null }
      if (trail === TOOL_DISPLAY_TRAIL.plan) return appendTodoToolCall(builder, call, source)
      const item = buildActivityItem(
        call,
        resultsById.get(call.id) ?? null,
        stampedAt,
        msg.compact,
        waitingToolCallIds,
        sessionIdForHistoryAddress ? { sessionId: sessionIdForHistoryAddress, turnId } : null
      )
      appendActivityItem(builder, item, source)
      builder.callSources.set(item.id, { sourceIndex, sourcePartIndex, sourceMessageId })
    }

    if (msg.output_parts.length > 0) {
      const byKey = new Map(msg.tool_calls.map((c) => [`${c.execution}:${c.id}`, c] as const))
      const byId = new Map<string, Array<HistoryToolCall>>()
      for (const c of msg.tool_calls) byId.set(c.id, [...(byId.get(c.id) ?? []), c])
      const firstText = msg.output_parts.findIndex((p) => p.type === "text")
      const lastText = msg.output_parts.findLastIndex((p) => p.type === "text" && p.text.trim())
      for (const [partIndex, part] of msg.output_parts.entries()) {
        if (part.type === "reasoning") appendReasoning(part.text, part.source_index)
        else if (part.type === "text")
          appendText(
            part.text,
            partIndex === firstText,
            partIndex === lastText,
            part.phase,
            part.source_index
          )
        else {
          const sameId = byId.get(part.tool_call_id) ?? []
          const call =
            byKey.get(`${part.execution}:${part.tool_call_id}`) ??
            (sameId.length === 1 ? sameId[0] : undefined)
          if (call) appendToolCall(call, part.source_index)
        }
      }
      continue
    }

    if (msg.reasoning.kind === REASONING_ROW.reasoned) appendReasoning(msg.reasoning.text, null)
    if (msg.content) appendText(msg.content, true, true, undefined, null)
    for (const c of msg.tool_calls)
      if (serverToolFacts(c.name).trail === TOOL_DISPLAY_TRAIL.plan) appendToolCall(c, null)
    for (const c of msg.tool_calls)
      if (serverToolFacts(c.name).trail !== TOOL_DISPLAY_TRAIL.plan) appendToolCall(c, null)
  }

  endActivity(builder)
  const items = splitAtBoundaries(builder.rows, boundaries, builder.callSources)

  if (turnShells.length > 0) {
    const byId = new Map(turnShells.map((s) => [s.turn_id, s] as const))
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const shell = item?.turn && item.turnId ? byId.get(item.turnId) : undefined
      if (!item?.turn || !shell) continue
      const open = activeRunId !== null && isNewestPage && item.id === activeTurnId
      const shellEnd = epochMs(shell.ended_at)
      let [endedAt, durationMs] = [item.turn.endedAt, item.turn.durationMs]
      if (open) [endedAt, durationMs] = [null, null]
      else if (item.id === item.turnId && shellEnd > item.turn.startedAt) {
        endedAt = shellEnd
        durationMs = shellEnd - item.turn.startedAt
      }
      items[i] = {
        ...item,
        turn: {
          ...item.turn,
          endedAt,
          durationMs,
          hasWork: shell.has_work,
          hasToolWork: shell.has_tool_work,
          toolCalls: shell.tool_calls
        }
      }
    }
  }

  if (activeRunId && isNewestPage) {
    const newest = newestHistoryActivity(items, activeTurnId)
    const markOngoing = (row: TranscriptActivityRow) =>
      row.activity.items.map((it) =>
        it.result === null ? { ...it, status: "ongoing" as const } : it
      )
    if (activeTurnId !== null) {
      for (let i = 0; i < items.length; i += 1) {
        const each = items[i]
        if (
          each &&
          i !== newest?.index &&
          each.role === TRANSCRIPT_ROLE.activity &&
          each.turnId === activeTurnId &&
          each.activity.items.some((it) => it.result === null)
        )
          items[i] = { ...each, activity: { ...each.activity, items: markOngoing(each) } }
      }
    }
    if (newest)
      items[newest.index] = {
        ...newest.row,
        activity: {
          ...newest.row.activity,
          done: false,
          label: "Calling",
          items: markOngoing(newest.row)
        }
      }
  }
  return items
}

export function projectTurnWorkTranscript(input: {
  readonly sessionId: string
  readonly turnId: string
  readonly messages: ReadonlyArray<HistoryMessage>
  readonly boundaries: ReadonlyArray<SourcePosition>
}): ReadonlyArray<TranscriptRow> {
  return projectMessagesToRows(input.messages, {
    boundaries: input.boundaries,
    sessionIdForHistoryAddress: input.sessionId
  }).filter((item) => item.turnId === input.turnId)
}

export function projectTurnBoundaryPositions(
  messages: ReadonlyArray<HistoryMessage>,
  turnId: string
): ReadonlyArray<SourcePosition> {
  return turnBoundariesFromRows(projectMessagesToRows(messages), turnId)
}
