import { isRecord } from "@arden-hq/std/json"
import { INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Option, Schema } from "effect"

const S = Schema
const NE = S.NonEmptyString
const Opt = S.optionalKey
const Null = S.NullOr
const UniqueIds = S.Array(NE).check(S.isUnique())

export const TRANSCRIPT_RESULT_PREVIEW_CHARS = 240
export const COMPACTION_KIND = { sessionHandoff: "session_handoff" } as const
export const SESSION_HANDOFF_MARKER = "[Session State Handoff]"

export const isSessionHandoff = (kind: unknown): kind is typeof COMPACTION_KIND.sessionHandoff =>
  kind === COMPACTION_KIND.sessionHandoff

export const MessageRoleSchema = S.Literals([
  "system",
  "developer",
  "user",
  "interaction",
  "assistant",
  "handoff",
  "tool"
] as const)

const decodeTs = S.decodeUnknownOption(S.DateTimeUtcFromString)
const StoredTimestampSchema = NE.check(
  S.makeFilter((v) => {
    const t = v.indexOf("T")
    const suf = t < 0 ? "" : v.slice(t + 1)
    return t >= 0 &&
      (suf.endsWith("Z") || suf.includes("+") || suf.includes("-")) &&
      Option.isSome(decodeTs(v))
      ? undefined
      : { path: [], issue: "must be an ISO timestamp with an explicit time zone" }
  })
)

const StoredPostOriginSchema = S.Struct({
  automation_id: NE,
  run_id: NE
})

export const StoredMessageEnvelopeSchema = S.StructWithRest(
  S.Struct({
    message_id: NE,
    role: MessageRoleSchema,
    created_at: StoredTimestampSchema,
    client_id: Opt(NE),
    turn_id: Opt(NE),
    applied_at: Opt(StoredTimestampSchema),
    superseded: Opt(S.Literal(true)),
    stopped: Opt(S.Literal(true)),
    private_text: Opt(S.Literal(true)),
    delivered_call_ids: Opt(UniqueIds),
    post: Opt(StoredPostOriginSchema)
  }),
  [S.Record(S.String, S.Json)]
)
export type StoredMessageEnvelope = (typeof StoredMessageEnvelopeSchema)["Type"]

export const isPostMessage = (message: StoredMessageEnvelope): boolean => message.post !== undefined

const TurnTriggerSchema = S.Struct({
  role: S.Literals([ROLE.user, ROLE.interaction] as const),
  sent_from: Opt(S.String)
})
export type TurnTrigger = (typeof TurnTriggerSchema)["Type"]

const decodeTurnTrigger = S.decodeUnknownOption(TurnTriggerSchema)

export const lastTurnTrigger = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>
): TurnTrigger | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === ROLE.user || message.role === ROLE.interaction) {
      return typeof message["sent_from"] === "string"
        ? { role: message.role, sent_from: message["sent_from"] }
        : { role: message.role }
    }
    if (message.role === ROLE.handoff) {
      const carried = Option.getOrUndefined(decodeTurnTrigger(message["arden_turn_trigger"]))
      if (carried !== undefined) return carried
    }
  }
  return undefined
}

const ManagedInputSchema = S.Struct({
  preview: S.String
})
const decodeManagedInput = S.decodeUnknownOption(ManagedInputSchema)

export const projectedManagedInputContent = (
  message: Readonly<Record<string, unknown>>,
  prependWhenMissingText = false
): unknown => {
  const managed = Option.getOrUndefined(decodeManagedInput(message["managed_input"]))
  const content = message["content"]
  if (managed === undefined) return content
  if (typeof content === "string") return managed.preview
  if (!Array.isArray(content)) return content
  let replaced = false
  const next = content.map((block) => {
    if (
      !replaced &&
      isRecord(block) &&
      block["type"] === "text" &&
      typeof block["text"] === "string"
    ) {
      replaced = true
      return { ...block, text: managed.preview }
    }
    return block
  })
  return replaced || !prependWhenMissingText
    ? next
    : [{ type: "text", text: managed.preview }, ...next]
}

export const projectManagedInput = (message: StoredMessageEnvelope): StoredMessageEnvelope => {
  const content = projectedManagedInputContent(message, true)
  return content === message.content
    ? message
    : { ...message, content: content as StoredMessageEnvelope["content"] }
}

export const MESSAGE_AUTHOR = {
  owner: "owner",
  answer: "answer",
  copy: "copy",
  automation: "automation",
  agent: "agent",
  app: "app",
  unknown: "unknown"
} as const
export type MessageAuthor = (typeof MESSAGE_AUTHOR)[keyof typeof MESSAGE_AUTHOR]

const INTERACTION_AUTHORS: Readonly<Record<string, MessageAuthor>> = {
  [INTERACTION_SOURCE.automation]: MESSAGE_AUTHOR.automation,
  [INTERACTION_SOURCE.harness]: MESSAGE_AUTHOR.app,
  [INTERACTION_SOURCE.agent]: MESSAGE_AUTHOR.agent,
  [INTERACTION_SOURCE.workflow]: MESSAGE_AUTHOR.agent,
  [INTERACTION_SOURCE.tool]: MESSAGE_AUTHOR.agent
}

export const messageAuthor = (m: Readonly<Record<string, unknown>>): MessageAuthor | null => {
  if (m.role !== ROLE.user && m.role !== ROLE.interaction) return null
  if (m.forked_from !== undefined) return MESSAGE_AUTHOR.copy
  if (m.role === ROLE.user) {
    if (m.sent_from !== undefined) return MESSAGE_AUTHOR.agent
    return m.question_answer === undefined ? MESSAGE_AUTHOR.owner : MESSAGE_AUTHOR.answer
  }
  return isRecord(m.from) && typeof m.from.source === "string"
    ? (INTERACTION_AUTHORS[m.from.source] ?? MESSAGE_AUTHOR.unknown)
    : MESSAGE_AUTHOR.unknown
}

export const isWrittenByPerson = (m: {
  readonly role: string
  readonly question_answer?: unknown
}): boolean => m.role === ROLE.user && m.question_answer === undefined

export const visibleMessageCount = (messages: ReadonlyArray<StoredMessageEnvelope>): number =>
  messages.filter(
    (m) =>
      m.role !== ROLE.system &&
      m.role !== ROLE.developer &&
      m.role !== ROLE.handoff &&
      typeof m.forked_from !== "string"
  ).length

export const withoutTurnStamp = (message: StoredMessageEnvelope): StoredMessageEnvelope => {
  const { turn_id: _turnId, ...bare } = message
  return bare
}

const sameOptStr = (a: unknown, b: ReadonlyArray<string> | undefined): boolean =>
  b === undefined
    ? a === undefined
    : Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i])

const collect = (
  checks: ReadonlyArray<readonly [boolean, ReadonlyArray<string>, string]>
): Array<Schema.FilterIssue> =>
  checks.flatMap(([bad, path, issue]) => (bad ? [{ path, issue }] : []))

const envelopeIssues = (r: {
  readonly messageId: string
  readonly role: string
  readonly clientId: string | null
  readonly createdAt: DateTime.Utc
  readonly envelope: StoredMessageEnvelope
}): Array<Schema.FilterIssue> => {
  const t = decodeTs(r.envelope.created_at)
  return collect([
    [r.envelope.message_id !== r.messageId, ["envelope", "message_id"], "must equal messageId"],
    [r.envelope.role !== r.role, ["envelope", "role"], "must equal role"],
    [
      Option.isNone(t) || !DateTime.Equivalence(t.value, r.createdAt),
      ["envelope", "created_at"],
      "must equal createdAt"
    ],
    [
      (r.envelope.client_id ?? null) !== r.clientId,
      ["envelope", "client_id"],
      "must equal clientId"
    ]
  ])
}

const CompactionReceipt = S.Struct({
  compactionId: NE,
  kind: S.Literal("session_handoff"),
  messageStart: Opt(S.Natural),
  messageEnd: Opt(S.Natural),
  messageStartId: Opt(NE),
  messageEndId: Opt(NE),
  parentCompactionId: Opt(NE),
  reason: Opt(NE),
  messagesBefore: S.Natural,
  messagesAfter: S.Natural,
  preservedTailIds: UniqueIds,
  toolResultRefs: Opt(UniqueIds),
  backgroundResultRefs: Opt(UniqueIds)
})

const SCALARS = [
  ["compaction_id", "compactionId"],
  ["kind", "kind"],
  ["messages_before", "messagesBefore"],
  ["messages_after", "messagesAfter"],
  ["message_start", "messageStart"],
  ["message_end", "messageEnd"],
  ["message_start_id", "messageStartId"],
  ["message_end_id", "messageEndId"],
  ["parent_compaction_id", "parentCompactionId"],
  ["reason", "reason"]
] as const

export const TranscriptMessageDraftSchema = S.Struct({
  messageId: NE,
  role: MessageRoleSchema,
  envelope: StoredMessageEnvelopeSchema,
  clientId: Null(NE),
  createdAt: S.DateTimeUtc,
  searchText: Null(S.String),
  compaction: Null(CompactionReceipt)
}).check(
  S.makeFilter((m) => {
    const issues = envelopeIssues(m)
    const rec = m.compaction
    const enc = isRecord(m.envelope.compaction) ? m.envelope.compaction : null
    if (m.role === ROLE.handoff && m.searchText !== null) {
      issues.push({ path: ["searchText"], issue: "a handoff message must not carry search text" })
    }
    if (rec !== null) {
      issues.push(
        ...collect([
          [m.role !== ROLE.handoff, ["role"], "a session handoff must be a handoff message"],
          [
            rec.compactionId !== m.messageId,
            ["compaction", "compactionId"],
            "must equal messageId"
          ],
          [
            typeof m.envelope.content !== "string" ||
              !m.envelope.content.startsWith(SESSION_HANDOFF_MARKER),
            ["envelope", "content"],
            `must start with ${SESSION_HANDOFF_MARKER}`
          ],
          [enc === null, ["envelope", "compaction"], "must be an object"],
          [
            enc !== null &&
              (SCALARS.some(([ek, rk]) => enc[ek] !== rec[rk]) ||
                !sameOptStr(enc.preserved_tail_ids, rec.preservedTailIds) ||
                !sameOptStr(enc.tool_result_refs, rec.toolResultRefs) ||
                !sameOptStr(enc.background_result_refs, rec.backgroundResultRefs)),
            ["envelope", "compaction"],
            "must match the receipt"
          ]
        ])
      )
    } else if (isSessionHandoff(enc?.kind)) {
      issues.push({ path: ["compaction"], issue: "is required for a session handoff" })
    }
    return issues
  })
)
export type TranscriptMessageDraft = (typeof TranscriptMessageDraftSchema)["Type"]

export const TranscriptMessageRecordSchema = S.Struct({
  sessionId: NE,
  messageId: NE,
  sequence: S.Natural,
  role: MessageRoleSchema,
  clientId: Null(NE),
  createdAt: S.DateTimeUtc,
  envelope: StoredMessageEnvelopeSchema
}).check(S.makeFilter(envelopeIssues))
export type TranscriptMessageRecord = (typeof TranscriptMessageRecordSchema)["Type"]

export const TranscriptPageSchema = S.Struct({
  records: S.Array(TranscriptMessageRecordSchema),
  hasMoreBefore: S.Boolean,
  hasMoreAfter: S.Boolean,
  firstSequence: Null(S.Natural),
  lastSequence: Null(S.Natural)
}).check(
  S.makeFilter((p) =>
    collect([
      [
        new Set(p.records.map((r) => r.sessionId)).size > 1,
        ["records"],
        "must belong to one session"
      ],
      [
        new Set(p.records.map((r) => r.messageId)).size !== p.records.length,
        ["records"],
        "message ids must be unique"
      ],
      [
        p.records.length === 0 && (p.hasMoreBefore || p.hasMoreAfter),
        ["records"],
        "an empty page cannot advertise more records"
      ],
      [
        p.records.some((r, i) => i > 0 && r.sequence <= (p.records[i - 1]?.sequence ?? -1)),
        ["records"],
        "sequences must be strictly increasing"
      ],
      [
        p.firstSequence !== (p.records[0]?.sequence ?? null),
        ["firstSequence"],
        "must match the first record"
      ],
      [
        p.lastSequence !== (p.records.at(-1)?.sequence ?? null),
        ["lastSequence"],
        "must match the last record"
      ]
    ])
  )
)
export type TranscriptPage = (typeof TranscriptPageSchema)["Type"]

const pageBase = {
  sessionId: NE,
  limit: S.Int.check(S.isBetween({ minimum: 1, maximum: 250 })),
  excludeRoles: Opt(S.Array(MessageRoleSchema).check(S.isUnique())),
  includeRoles: Opt(S.Array(MessageRoleSchema).check(S.isUnique()))
} as const
export const TranscriptPageQuerySchema = S.Union([
  S.Struct({ _tag: S.Literal("Latest"), ...pageBase }),
  S.Struct({ _tag: S.Literal("Before"), ...pageBase, sequence: S.Natural }),
  S.Struct({
    _tag: S.Literal("After"),
    ...pageBase,
    sequence: S.Int.check(S.isGreaterThanOrEqualTo(-1))
  }),
  S.Struct({ _tag: S.Literal("Around"), ...pageBase, sequence: S.Natural })
]).pipe(S.toTaggedUnion("_tag"))
export type TranscriptPageQuery = (typeof TranscriptPageQuerySchema)["Type"]

const workBase = {
  sessionId: NE,
  turnId: NE,
  limit: S.Int.check(S.isBetween({ minimum: 1, maximum: 100 }))
} as const
export const TranscriptTurnWorkPageQuerySchema = S.Union([
  S.Struct({ _tag: S.Literal("Latest"), ...workBase }),
  S.Struct({ _tag: S.Literal("Before"), ...workBase, sequence: S.Natural }),
  S.Struct({ _tag: S.Literal("After"), ...workBase, sequence: S.Natural })
]).pipe(S.toTaggedUnion("_tag"))
export type TranscriptTurnWorkPageQuery = (typeof TranscriptTurnWorkPageQuerySchema)["Type"]

export const TranscriptSearchInputSchema = S.Struct({
  requestingSessionId: NE,
  allSpaces: Opt(S.Boolean),
  query: S.Trim.check(S.isMinLength(1), S.isMaxLength(500)),
  limit: S.Int.check(S.isBetween({ minimum: 1, maximum: 100 })),
  offset: S.Natural,
  sessionRef: Opt(NE),
  since: Opt(StoredTimestampSchema),
  before: Opt(StoredTimestampSchema),
  roles: Opt(S.Array(MessageRoleSchema).check(S.isUnique())),
  includeArchived: Opt(S.Boolean),
  includeTitles: Opt(S.Boolean)
})
export type TranscriptSearchInput = (typeof TranscriptSearchInputSchema)["Type"]

export const TranscriptSearchPageSchema = S.Struct({
  hits: S.Array(
    S.Struct({
      sessionId: NE,
      sessionRef: NE,
      sessionName: Null(S.String),
      spaceName: Opt(S.String),
      messageId: NE,
      sequence: S.Natural,
      role: MessageRoleSchema,
      author: Opt(S.String),
      createdAt: StoredTimestampSchema,
      snippet: S.String.check(S.isMaxLength(800)),
      matchCount: S.Int.check(S.isGreaterThanOrEqualTo(1))
    })
  ),
  titleMatches: Opt(
    S.Array(
      S.Struct({
        sessionId: NE,
        sessionRef: NE,
        sessionName: NE,
        spaceName: Opt(S.String),
        lastActivity: StoredTimestampSchema
      })
    )
  ),
  hasMore: S.Boolean,
  indexing: S.Boolean
})
export type TranscriptSearchPage = (typeof TranscriptSearchPageSchema)["Type"]
