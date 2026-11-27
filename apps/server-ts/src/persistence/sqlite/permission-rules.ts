import path from "node:path"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { Statement as DefaultApprovalModeStatement } from "effect/unstable/sql/Statement"
import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import { CONNECTION_ARRIVAL } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SOURCE_KIND } from "@arden-hq/protocol/spaces/work"
import { TASK_PROPOSAL_STATUS } from "@arden-hq/protocol/proposals"
import { homedir } from "node:os"
import { isActiveRunStatus, RUN_QUESTION_ANSWER } from "@arden-hq/protocol/runs"
import {
  type ApprovalMode,
  DEFAULT_APPROVAL_MODE,
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT,
  type PermissionPathAccess,
  WORDS_RULE_REPLACES
} from "@arden-hq/protocol/permissions"

import type { ProposalRow } from "./work-inference.js"
import type { StoredResolveAnswer } from "../runs/stored-question.js"
import type { TaskSourceRecord } from "../work/task-record.js"
import type { WorkStoreError } from "../work/store.js"
import {
  CAPABILITY_OFFER_DECLINE,
  type CapabilityOfferStore,
  CapabilityOfferStoreError
} from "../capability-offers/store.js"
import { STORE_REASON } from "../errors.js"
import {
  allowSubjects,
  changeJson,
  OFFER_SOURCE,
  type OfferChoice,
  offerChoiceList,
  OfferChoiceSchema,
  PERMISSION_CHANGE,
  type PermissionChange,
  PermissionChangeSchema,
  type PermissionOfferRecord
} from "../permissions/offer.js"
import { candidateConnected, type OfferCandidate } from "../capability-offers/match.js"
import { currentIso } from "../../runtime/clock.js"
import { decodeJson } from "./json.js"
import { enqueueRunDelivery, workError } from "./work-records.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { ownerWordsSql } from "./turns.js"
import { tooWide } from "../../fs/protected-paths.js"
import {
  type PermissionRule,
  PermissionRules,
  PermissionRulesError,
  type PermissionRulesOperation,
  RULE_CHANGE,
  RULE_SOURCE,
  type RuleChange,
  type RuleInput,
  RuleInputSchema,
  type RuleList,
  ruleOfSetting,
  type RuleSource,
  type RuleSubject,
  RuleSubjectSchema,
  type WordsInput,
  wordsRuleText
} from "../permissions/rules.js"
import { type RunContext, RunContextSchema } from "../runs/stored-context.js"

const CandidatesSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("preset"),
      id: Schema.NonEmptyString,
      title: Schema.NonEmptyString
    }),
    Schema.Struct({
      kind: Schema.Literal("url"),
      url: Schema.NonEmptyString,
      title: Schema.NonEmptyString
    })
  ])
)

interface OfferRow {
  readonly session_id: string
  readonly tool_call_id: string
  readonly run_id: string
  readonly candidates_json: string
  readonly offered_at: string
}

const UNRECORDED: RunContext = { origin: { kind: "unrecorded" }, task: null }

const connectionBody = (server: string, outcome: "connected" | "declined"): string =>
  `<connection_result>${JSON.stringify({
    server,
    outcome,
    instruction:
      outcome === CONNECTION_ARRIVAL.connected
        ? `The user connected ${server}. Its tools are available now; continue the task.`
        : `The user chose not to connect ${server}. Continue without it; do not offer it again.`
  })}</connection_result>`

const settle = Effect.fn("CapabilityOffers.settle")(function* (
  sql: SqlClient.SqlClient,
  row: OfferRow,
  outcome: "connected" | "declined",
  server: string,
  at: string
) {
  const latest = yield* sql<{
    readonly run_id: string
  }>`SELECT run_id FROM chat_runs WHERE session_id = ${row.session_id}
    ORDER BY started_at DESC, run_id DESC LIMIT 1`
  if (latest[0]?.run_id !== row.run_id) {
    yield* sql`UPDATE capability_offers SET outcome = 'expired', outcome_at = ${at}
      WHERE session_id = ${row.session_id} AND tool_call_id = ${row.tool_call_id}
        AND outcome IS NULL`
    return false
  }
  const updated = yield* sql`UPDATE capability_offers SET outcome = ${outcome}, outcome_at = ${at}
    WHERE session_id = ${row.session_id} AND tool_call_id = ${row.tool_call_id}
      AND outcome IS NULL RETURNING tool_call_id`
  if (updated.length === 0) return false
  const stored = yield* sql<{
    readonly context: string | null
  }>`SELECT json_extract(metadata_json, '$.run_context') AS context
    FROM chat_runs WHERE run_id = ${row.run_id}`
  const storedContext = stored[0]?.context
  const context =
    storedContext === null || storedContext === undefined
      ? UNRECORDED
      : yield* decodeJson(RunContextSchema, storedContext).pipe(
          Effect.catch(() => Effect.succeed(UNRECORDED))
        )
  yield* enqueueRunDelivery({
    sql,
    eventId: `capability-offer:${row.session_id}:${row.tool_call_id}`,
    now: at,
    subject: outcome === CONNECTION_ARRIVAL.connected ? "Connection made" : "Connection declined",
    body: connectionBody(server, outcome),
    payload: {
      kind: "connection",
      sessionId: row.session_id,
      context,
      runIds: [row.run_id],
      questionId: null,
      connection: {
        tool_call_id: row.tool_call_id,
        server,
        outcome,
        offered_at: row.offered_at,
        at
      }
    }
  })
  return true
})

const titlesOf = (candidates: ReadonlyArray<OfferCandidate>): string =>
  candidates.map((candidate) => candidate.title).join(", ")

export const makeCapabilityOfferStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): CapabilityOfferStore["Service"] => {
  const sql = writer.sql
  const now = Effect.sync(currentIso)

  const failed = (message: string) => (cause: unknown) =>
    new CapabilityOfferStoreError({ reason: "storage", message, cause })

  const record: CapabilityOfferStore["Service"]["record"] = (input) =>
    now.pipe(
      Effect.flatMap((at) => {
        const satisfied = input.connected.some(
          (server) => candidateConnected(input.candidates, server) !== undefined
        )
        return writer.run(
          sql`INSERT INTO capability_offers (session_id, tool_call_id, run_id, candidates_json,
          offered_at, outcome, outcome_at)
        VALUES (${input.sessionId}, ${input.toolCallId}, ${input.runId},
          ${JSON.stringify(input.candidates)}, ${at},
          ${satisfied ? "connected" : null}, ${satisfied ? at : null})
        ON CONFLICT(session_id, tool_call_id) DO NOTHING`
        )
      }),
      Effect.mapError(failed("Could not keep the connection offer")),
      Effect.asVoid
    )

  const connected: CapabilityOfferStore["Service"]["connected"] = (server) =>
    writer
      .transact(
        Effect.gen(function* () {
          const at = yield* now
          const open =
            yield* sql<OfferRow>`SELECT session_id, tool_call_id, run_id, candidates_json,
          offered_at FROM capability_offers WHERE outcome IS NULL ORDER BY offered_at`
          const answered: Array<string> = []
          for (const row of open) {
            const candidates = yield* decodeJson(CandidatesSchema, row.candidates_json).pipe(
              Effect.catch(() => Effect.succeed([]))
            )
            const match = candidateConnected(candidates, server)
            if (match === undefined) continue
            if (yield* settle(sql, row, "connected", match.title, at))
              answered.push(row.tool_call_id)
          }
          return answered
        })
      )
      .pipe(Effect.mapError(failed("Could not answer the connection offers")))

  const decline: CapabilityOfferStore["Service"]["decline"] = (input) =>
    writer
      .transact(
        Effect.gen(function* () {
          const at = yield* now
          const rows = yield* sql<OfferRow & { readonly outcome: string | null }>`SELECT session_id,
          tool_call_id, run_id, candidates_json, offered_at, outcome FROM capability_offers
          WHERE session_id = ${input.sessionId} AND tool_call_id = ${input.toolCallId}`
          const row = rows[0]
          if (row === undefined) return CAPABILITY_OFFER_DECLINE.unknown
          if (row.outcome !== null) return CAPABILITY_OFFER_DECLINE.alreadyAnswered
          const candidates = yield* decodeJson(CandidatesSchema, row.candidates_json).pipe(
            Effect.catch(() => Effect.succeed([]))
          )
          const settled = yield* settle(sql, row, "declined", titlesOf(candidates) || "it", at)
          return settled
            ? CAPABILITY_OFFER_DECLINE.declined
            : CAPABILITY_OFFER_DECLINE.alreadyAnswered
        })
      )
      .pipe(Effect.mapError(failed("Could not decline the connection offer")))

  const list: CapabilityOfferStore["Service"]["list"] = (sessionId) =>
    writer
      .run(
        sql<{
          readonly tool_call_id: string
          readonly outcome: "connected" | "declined" | "expired" | null
          readonly offered_at: string
        }>`SELECT tool_call_id, outcome, offered_at FROM capability_offers
        WHERE session_id = ${sessionId} ORDER BY offered_at`
      )
      .pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            toolCallId: row.tool_call_id,
            outcome: row.outcome,
            offeredAt: row.offered_at
          }))
        ),
        Effect.mapError(failed("Could not read the connection offers"))
      )

  return { record, connected, decline, list }
}

export const OFFER_EXPIRY_HOURS = 48

export const OFFER_LATER_HOURS = 24

export const citedTurnFinished = (runStatuses: ReadonlyArray<string>): boolean =>
  runStatuses.length > 0 && !runStatuses.some(isActiveRunStatus)

export const UNFINISHED_TURN =
  "That chat turn has not finished, or is not a turn of one of your chats; wait for its outcome and review again"

const anchors = (kind: TaskSourceRecord["kind"]): boolean => {
  switch (kind) {
    case SOURCE_KIND.chat:
    case SOURCE_KIND.task:
    case SOURCE_KIND.connection_item:
      return true
    case SOURCE_KIND.memory:
    case SOURCE_KIND.space:
      return false
  }
}

export const OFFER_NEEDS_ANCHOR =
  "A Memory page is background, not a reason to offer a Task. Cite the chat turn or the mail item that asks for this outcome (a Task's worker may cite its own Task); if none does, offer nothing."

export const offerAnchorRefusal = (
  sources: ReadonlyArray<{ readonly kind: TaskSourceRecord["kind"] }>
): string | undefined =>
  sources.some((source) => anchors(source.kind)) ? undefined : OFFER_NEEDS_ANCHOR

export const storedOfferStands = (
  stored: Pick<ProposalRow, "status" | "evidence_revision_key" | "candidate_hash"> & {
    readonly retired_evidence_key: string | null
  },
  call: { readonly evidenceKey: string; readonly candidateHash: string }
): boolean => {
  switch (stored.status) {
    case TASK_PROPOSAL_STATUS.accepted:
    case TASK_PROPOSAL_STATUS.rejected:
    case TASK_PROPOSAL_STATUS.expired:
      return true
    case TASK_PROPOSAL_STATUS.retired:
      return (
        stored.evidence_revision_key === call.evidenceKey ||
        stored.retired_evidence_key === call.evidenceKey
      )
    case TASK_PROPOSAL_STATUS.offered:
      return stored.candidate_hash === call.candidateHash
    case TASK_PROPOSAL_STATUS.held:
      return false
  }
}

export const defaultModeSql = (sql: SqlClient.SqlClient): DefaultApprovalModeStatement<Row> =>
  sql`COALESCE((SELECT default_mode FROM permission_settings WHERE singleton_id = 1),
    ${DEFAULT_APPROVAL_MODE})`

export const readDefaultApprovalMode = Effect.fn("DefaultApprovalMode.read")(function* (
  sql: SqlClient.SqlClient
) {
  const rows = yield* sql<{ readonly mode: string }>`SELECT ${defaultModeSql(sql)} AS mode`
  return yield* Schema.decodeUnknownEffect(ApprovalModeSchema)(rows[0]?.mode)
})

export const writeDefaultApprovalMode = (
  sql: SqlClient.SqlClient,
  mode: ApprovalMode
): DefaultApprovalModeStatement<Row> =>
  sql`INSERT INTO permission_settings (singleton_id, default_mode) VALUES (1, ${mode})
    ON CONFLICT (singleton_id) DO UPDATE SET default_mode = excluded.default_mode`

interface RuleRow {
  readonly rule_id: string
  readonly list_kind: RuleList["kind"]
  readonly space_id: string | null
  readonly automation_id: string | null
  readonly subject_kind: Exclude<RuleSubject["kind"], typeof PERMISSION_RULE_SUBJECT.site>
  readonly tool_name: string | null
  readonly server_name: string | null
  readonly executable_path: string | null
  readonly argument_prefix_json: string | null
  readonly words: string | null
  readonly origin: string | null
  readonly path: string | null
  readonly access: PermissionPathAccess | null
  readonly key_name: string | null
  readonly key_id: string | null
  readonly decision: PermissionRule["decision"]
  readonly source_kind: PermissionRule["source"]["kind"]
  readonly source_run_id: string | null
  readonly created_at: string | null
  readonly from_rule_id: string | null
}

const COLUMNS = `rule_id, list_kind, space_id, automation_id, subject_kind, tool_name, server_name, executable_path,
  argument_prefix_json, words, origin, path, access, key_name, key_id, decision, source_kind, source_run_id, created_at, from_rule_id`

const error = (
  operation: PermissionRulesOperation,
  reason: PermissionRulesError["reason"],
  message: string,
  cause?: unknown
) =>
  new PermissionRulesError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const storage = (operation: PermissionRulesOperation, message: string) => (cause: unknown) =>
  cause instanceof PermissionRulesError ? cause : error(operation, "storage", message, cause)

const ArgumentsJsonSchema = Schema.fromJsonString(Schema.Array(Schema.NonEmptyString))

const ruleFromRow = Effect.fn("SqlitePermissionRules.fromRow")(function* (row: RuleRow) {
  const corrupt = (cause: unknown) => error("list", "storage", "A stored rule is corrupt", cause)
  const argumentPrefix =
    row.argument_prefix_json === null
      ? undefined
      : yield* Schema.decodeUnknownEffect(ArgumentsJsonSchema)(row.argument_prefix_json).pipe(
          Effect.mapError(corrupt)
        )
  const site = row.subject_kind === PERMISSION_RULE_SUBJECT.tool && row.origin !== null
  const subject = yield* Schema.decodeUnknownEffect(RuleSubjectSchema)({
    kind: site ? PERMISSION_RULE_SUBJECT.site : row.subject_kind,
    tool: row.tool_name ?? undefined,
    origin: row.origin ?? undefined,
    server: site
      ? undefined
      : (row.server_name ?? (row.subject_kind === PERMISSION_RULE_SUBJECT.tool ? null : undefined)),
    executable: row.executable_path ?? undefined,
    argumentPrefix,
    text: row.words ?? undefined,
    path: row.path ?? undefined,
    access: row.access ?? undefined,
    name: row.key_name ?? undefined,
    keyId: row.key_id ?? undefined
  }).pipe(Effect.mapError(corrupt))
  const list: RuleList = yield* decodeRuleList(row, corrupt)
  return {
    id: row.rule_id,
    subject,
    list,
    decision: row.decision,
    source: { kind: row.source_kind, runId: row.source_run_id },
    createdAt: row.created_at,
    fromRuleId: row.from_rule_id
  } satisfies PermissionRule
})

const decodeRuleList = (
  row: Pick<RuleRow, "list_kind" | "space_id" | "automation_id">,
  corrupt: (cause: unknown) => PermissionRulesError
) => {
  switch (row.list_kind) {
    case PERMISSION_RULE_LIST.global:
      return Effect.succeed({ kind: PERMISSION_RULE_LIST.global })
    case PERMISSION_RULE_LIST.system:
      return Effect.succeed({ kind: PERMISSION_RULE_LIST.system })
    case PERMISSION_RULE_LIST.space:
      return row.space_id === null
        ? Effect.fail(corrupt("Space rule is missing space_id"))
        : Effect.succeed({ kind: PERMISSION_RULE_LIST.space, spaceId: row.space_id })
    case PERMISSION_RULE_LIST.automation:
      return row.automation_id === null
        ? Effect.fail(corrupt("Automation rule is missing automation_id"))
        : Effect.succeed({
            kind: PERMISSION_RULE_LIST.automation,
            automationId: row.automation_id
          })
  }
}

const rulesFromRows = (rows: ReadonlyArray<RuleRow>) => Effect.forEach(rows, ruleFromRow)

const identity = (input: Pick<RuleInput, "subject" | "list">) => {
  const { subject, list } = input
  return {
    list_kind: list.kind,
    space_id: list.kind === PERMISSION_RULE_LIST.space ? list.spaceId : null,
    automation_id: list.kind === PERMISSION_RULE_LIST.automation ? list.automationId : null,
    subject_kind:
      subject.kind === PERMISSION_RULE_SUBJECT.site ? PERMISSION_RULE_SUBJECT.tool : subject.kind,
    tool_name:
      subject.kind === PERMISSION_RULE_SUBJECT.tool || subject.kind === PERMISSION_RULE_SUBJECT.site
        ? subject.tool
        : null,
    server_name:
      subject.kind === PERMISSION_RULE_SUBJECT.tool ||
      subject.kind === PERMISSION_RULE_SUBJECT.connector
        ? subject.server
        : null,
    executable_path: subject.kind === PERMISSION_RULE_SUBJECT.command ? subject.executable : null,
    argument_prefix_json:
      subject.kind === PERMISSION_RULE_SUBJECT.command
        ? JSON.stringify(subject.argumentPrefix)
        : null,
    words: subject.kind === PERMISSION_RULE_SUBJECT.words ? subject.text : null,
    origin: subject.kind === PERMISSION_RULE_SUBJECT.site ? subject.origin : null,
    path: subject.kind === PERMISSION_RULE_SUBJECT.path ? subject.path : null,
    access: subject.kind === PERMISSION_RULE_SUBJECT.path ? subject.access : null,
    key_name: subject.kind === PERMISSION_RULE_SUBJECT.vaultKey ? subject.name : null,
    key_id: subject.kind === PERMISSION_RULE_SUBJECT.vaultKey ? subject.keyId : null
  }
}

export const saveRuleInTransaction = Effect.fn("SqlitePermissionRules.saveInTransaction")(
  function* (sql: SqlClient.SqlClient, raw: RuleInput) {
    const input = yield* Schema.decodeUnknownEffect(RuleInputSchema)(raw).pipe(
      Effect.mapError((cause) => error("save", "invalid", "Invalid permission rule", cause))
    )
    if (
      input.subject.kind === PERMISSION_RULE_SUBJECT.hostCommands &&
      input.decision !== PERMISSION_RULE_DECISION.ask
    )
      return yield* error("save", "invalid", "Commands on your Mac can only be set to ask")
    if (
      input.subject.kind === PERMISSION_RULE_SUBJECT.path &&
      input.decision !== PERMISSION_RULE_DECISION.never
    ) {
      const files = yield* sql<{ readonly file: string }>`SELECT file FROM pragma_database_list
        WHERE name = 'main'`
      const file = files[0]?.file ?? ""
      const stateRoots = file === "" ? [] : [path.dirname(file)]
      if (tooWide(input.subject.path, { stateRoots, home: homedir() }))
        return yield* error("save", "invalid", "That folder is too wide to allow")
    }
    if (
      input.subject.kind === PERMISSION_RULE_SUBJECT.path &&
      input.decision === PERMISSION_RULE_DECISION.ask
    )
      return yield* error("save", "invalid", "A folder rule allows or never")
    const key = identity(input)
    if (key.server_name !== null) {
      const server = yield* sql<{ readonly name: string }>`SELECT name FROM mcp_servers
        WHERE name = ${key.server_name}`
      if (server.length === 0)
        return yield* error("save", "not_found", "That connector is no longer connected")
    }
    const source = input.source
    const sourceRun = source.kind === RULE_SOURCE.card ? source.runId : null
    const sourceCall = source.kind === RULE_SOURCE.card ? source.toolCallId : null
    const sourceQuestion = source.kind === RULE_SOURCE.offer ? source.questionId : null
    const now = DateTime.formatIso(yield* DateTime.now)
    const existing = yield* sql<RuleRow>`SELECT ${sql.unsafe(COLUMNS)} FROM permission_rules
      WHERE list_kind = ${key.list_kind} AND space_id IS ${key.space_id}
        AND automation_id IS ${key.automation_id}
        AND subject_kind = ${key.subject_kind} AND tool_name IS ${key.tool_name}
        AND executable_path IS ${key.executable_path}
        AND argument_prefix_json IS ${key.argument_prefix_json} AND words IS ${key.words}
        AND origin IS ${key.origin} AND path IS ${key.path} AND access IS ${key.access}
        AND key_id IS ${key.key_id}
        AND (subject_kind != 'connector' OR server_name IS ${key.server_name})`
    const held = existing[0]
    const from = input.fromRuleId ?? null
    if (held !== undefined && (held.decision === input.decision || from !== null))
      return yield* ruleFromRow(held)
    const rows =
      held === undefined
        ? yield* sql<RuleRow>`INSERT INTO permission_rules (
            rule_id, list_kind, space_id, automation_id, subject_kind, tool_name, server_name, executable_path,
            argument_prefix_json, words, origin, path, access, key_name, key_id, decision, source_kind,
            source_run_id, source_tool_call_id, source_question_id, created_at, from_rule_id
          ) VALUES (
            ${yield* nextId}, ${key.list_kind}, ${key.space_id}, ${key.automation_id}, ${key.subject_kind},
            ${key.tool_name}, ${key.server_name}, ${key.executable_path}, ${key.argument_prefix_json}, ${key.words}, ${key.origin}, ${key.path}, ${key.access}, ${key.key_name}, ${key.key_id}, ${input.decision},
            ${source.kind}, ${sourceRun}, ${sourceCall}, ${sourceQuestion}, ${now}, ${from}
          ) RETURNING ${sql.unsafe(COLUMNS)}`
        : yield* sql<RuleRow>`UPDATE permission_rules SET decision = ${input.decision},
            source_kind = ${source.kind}, source_run_id = ${sourceRun},
            source_tool_call_id = ${sourceCall}, source_question_id = ${sourceQuestion},
            created_at = ${now}
          WHERE rule_id = ${held.rule_id} RETURNING ${sql.unsafe(COLUMNS)}`
    const row = rows[0]
    if (row === undefined) return yield* error("save", "storage", "The rule was not saved")
    return yield* ruleFromRow(row)
  },
  (effect) => effect.pipe(Effect.mapError(storage("save", "Could not save the permission rule")))
)

const saveWordsInTransaction = Effect.fn("SqlitePermissionRules.saveWordsInTransaction")(
  function* (sql: SqlClient.SqlClient, input: WordsInput) {
    if (input.replaces.kind === WORDS_RULE_REPLACES.rule) {
      const replaced = yield* sql<{
        readonly subject_kind: RuleRow["subject_kind"]
      }>`SELECT subject_kind
        FROM permission_rules WHERE rule_id = ${input.replaces.rule_id}`
      if (replaced[0]?.subject_kind !== PERMISSION_RULE_SUBJECT.words)
        return yield* error("save", "not_found", "That rule was not found")
      yield* changeRuleInTransaction(sql, {
        ruleId: input.replaces.rule_id,
        decision: "remove",
        source: input.source,
        list: input.list
      })
    }
    const words = yield* saveRuleInTransaction(sql, {
      subject: { kind: "words", text: wordsRuleText(input.text) },
      list: input.list,
      decision: input.decision,
      source: input.source
    })
    yield* sql`DELETE FROM permission_rules WHERE from_rule_id = ${words.id}`
    for (const rule of input.rules) {
      if (
        rule.decision === PERMISSION_RULE_DECISION.allow &&
        (yield* allowOverrides(sql, { subject: rule.subject, list: input.list }))
      )
        continue
      yield* saveRuleInTransaction(sql, {
        subject: rule.subject,
        list: input.list,
        decision: rule.decision,
        source: input.source,
        fromRuleId: words.id
      })
    }
    return words
  },
  (effect) => effect.pipe(Effect.mapError(storage("save", "Could not save the rule")))
)

const changeRuleInTransaction = Effect.fn("SqlitePermissionRules.changeInTransaction")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly ruleId: string
      readonly decision: RuleChange
      readonly source: RuleSource
      readonly list?: RuleList
    }
  ) {
    const operation = input.decision === RULE_CHANGE.remove ? "remove" : "save"
    const rows = yield* sql<RuleRow>`SELECT ${sql.unsafe(COLUMNS)} FROM permission_rules
      WHERE rule_id = ${input.ruleId}`
    const held = rows[0] === undefined ? undefined : yield* ruleFromRow(rows[0])
    if (held === undefined || (input.list !== undefined && !sameRuleList(held.list, input.list)))
      return yield* error(operation, "not_found", "That rule was not found")
    if (input.decision === RULE_CHANGE.remove) {
      yield* sql`DELETE FROM permission_rules WHERE rule_id = ${input.ruleId}`
      return held
    }
    const saved = yield* saveRuleInTransaction(sql, {
      subject: held.subject,
      list: held.list,
      decision: input.decision,
      source: input.source
    })
    if (held.subject.kind === PERMISSION_RULE_SUBJECT.words) {
      const children = yield* sql<RuleRow>`SELECT ${sql.unsafe(COLUMNS)} FROM permission_rules
        WHERE from_rule_id = ${held.id}`
      yield* sql`DELETE FROM permission_rules WHERE from_rule_id = ${held.id}`
      const decision = input.decision
      for (const row of children) {
        const child = yield* ruleFromRow(row)
        if (
          child.subject.kind === PERMISSION_RULE_SUBJECT.path &&
          decision === PERMISSION_RULE_DECISION.ask
        )
          continue
        if (
          decision === PERMISSION_RULE_DECISION.allow &&
          (yield* allowOverrides(sql, { subject: child.subject, list: held.list }))
        )
          continue
        yield* saveRuleInTransaction(sql, {
          subject: child.subject,
          list: held.list,
          decision,
          source: input.source,
          fromRuleId: held.id
        })
      }
    }
    return saved
  },
  (effect) => effect.pipe(Effect.mapError(storage("save", "Could not change the permission rule")))
)

const sameRuleList = (left: RuleList, right: RuleList): boolean => {
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case PERMISSION_RULE_LIST.global:
    case PERMISSION_RULE_LIST.system:
      return true
    case PERMISSION_RULE_LIST.space:
      return right.kind === PERMISSION_RULE_LIST.space && left.spaceId === right.spaceId
    case PERMISSION_RULE_LIST.automation:
      return (
        right.kind === PERMISSION_RULE_LIST.automation && left.automationId === right.automationId
      )
  }
}

const allowOverrides = Effect.fn("SqlitePermissionRules.allowOverrides")(
  function* (sql: SqlClient.SqlClient, input: Pick<RuleInput, "subject" | "list">) {
    const key = identity(input)
    const held = yield* sql<{ readonly rule_id: string }>`SELECT rule_id FROM permission_rules
      WHERE (subject_kind = ${key.subject_kind} AND tool_name IS ${key.tool_name}
          AND executable_path IS ${key.executable_path}
          AND argument_prefix_json IS ${key.argument_prefix_json} AND words IS ${key.words}
          AND origin IS ${key.origin}
          AND (subject_kind != 'connector' OR server_name IS ${key.server_name})
          AND ((list_kind = ${key.list_kind} AND space_id IS ${key.space_id} AND automation_id IS ${key.automation_id})
            OR (list_kind = 'global' AND decision != 'allow')))
        OR (${key.origin} IS NOT NULL AND subject_kind = 'tool' AND tool_name = ${key.tool_name}
          AND origin IS NULL
          AND ((list_kind = ${key.list_kind} AND space_id IS ${key.space_id} AND automation_id IS ${key.automation_id})
            OR (list_kind = 'global' AND decision != 'allow')))
        OR (${key.list_kind} != 'global' AND list_kind = 'global' AND decision != 'allow'
          AND server_name = ${key.server_name}
          AND ((${key.subject_kind} = 'connector' AND subject_kind = 'tool')
            OR (${key.subject_kind} = 'tool' AND subject_kind = 'connector')))
      LIMIT 1`
    return held.length > 0
  },
  (effect) => effect.pipe(Effect.mapError(storage("list", "Could not read the rules")))
)

export const allowsSave = Effect.fn("SqlitePermissionRules.allowsSave")(function* (
  sql: SqlClient.SqlClient,
  input: Pick<RuleInput, "list"> & { readonly subjects: ReadonlyArray<RuleInput["subject"]> }
) {
  for (const subject of input.subjects)
    if (yield* allowOverrides(sql, { subject, list: input.list })) return false
  return true
})

export const saveAllowsInTransaction = Effect.fn("SqlitePermissionRules.saveAllowsInTransaction")(
  function* (
    sql: SqlClient.SqlClient,
    input: Omit<RuleInput, "decision" | "subject"> & {
      readonly subjects: ReadonlyArray<RuleInput["subject"]>
    }
  ) {
    if (!(yield* allowsSave(sql, input))) return false
    for (const subject of input.subjects)
      yield* saveRuleInTransaction(sql, {
        subject,
        list: input.list,
        source: input.source,
        decision: "allow"
      })
    return true
  }
)

const rulesInLists = Effect.fn("SqlitePermissionRules.inLists")(
  function* (sql: SqlClient.SqlClient, lists: ReadonlyArray<RuleList>) {
    const spaces = lists.flatMap((list) =>
      list.kind === PERMISSION_RULE_LIST.space ? [list.spaceId] : []
    )
    const automations = lists.flatMap((list) =>
      list.kind === PERMISSION_RULE_LIST.automation ? [list.automationId] : []
    )
    const rows = yield* sql<RuleRow>`SELECT ${sql.unsafe(COLUMNS)} FROM permission_rules
      WHERE (list_kind = 'global' AND ${lists.some((list) => list.kind === PERMISSION_RULE_LIST.global) ? 1 : 0})
        OR (list_kind = 'system' AND ${lists.some((list) => list.kind === PERMISSION_RULE_LIST.system) ? 1 : 0})
        OR (list_kind = 'space' AND ${spaces.length === 0 ? sql`0` : sql.in("space_id", spaces)})
        OR (list_kind = 'automation' AND ${automations.length === 0 ? sql`0` : sql.in("automation_id", automations)})
      ORDER BY rule_id`
    return yield* rulesFromRows(rows)
  },
  (effect) => effect.pipe(Effect.mapError(storage("list", "Could not read permission rules")))
)

export const makePermissionRules = ({
  writer
}: Pick<PersistenceDeps, "writer">): PermissionRules["Service"] => {
  const sql = writer.sql
  const list = Effect.fn("SqlitePermissionRules.list")(function* () {
    const rows = yield* sql<RuleRow>`SELECT ${sql.unsafe(COLUMNS)} FROM permission_rules
      ORDER BY created_at IS NULL, created_at DESC, rule_id DESC`.pipe(
      Effect.mapError(storage("list", "Could not list permission rules"))
    )
    return yield* rulesFromRows(rows)
  })

  const inLists = (lists: ReadonlyArray<RuleList>) => rulesInLists(sql, lists)

  const save = (input: RuleInput) =>
    writer
      .transact(saveRuleInTransaction(sql, input))
      .pipe(Effect.mapError(storage("save", "Could not save the permission rule")))

  const change = (input: Parameters<PermissionRules["Service"]["change"]>[0]) =>
    writer
      .transact(changeRuleInTransaction(sql, input))
      .pipe(Effect.mapError(storage("save", "Could not change the permission rule")))

  const saveWords = (input: WordsInput) =>
    writer
      .transact(saveWordsInTransaction(sql, input))
      .pipe(Effect.mapError(storage("save", "Could not save the rule")))

  return PermissionRules.of({ list, inLists, save, saveWords, change })
}

const OfferChoicesSchema = Schema.Array(OfferChoiceSchema)

const StoredPermissionOfferSchema = Schema.Struct({
  session_id: Schema.NonEmptyString,
  tool_name: Schema.NullOr(Schema.String),
  server_name: Schema.NullOr(Schema.String),
  change: PermissionChangeSchema,
  source_kind: Schema.Literals(Object.values(OFFER_SOURCE)),
  source_message_id: Schema.NullOr(Schema.String),
  choices: OfferChoicesSchema,
  decision: Schema.NullOr(
    Schema.Literals(["chat", "space", "automation", "system", "everywhere", "no"] as const)
  ),
  settled_at: Schema.NullOr(Schema.String)
})

const deliveredSql = (sql: SqlClient.SqlClient, message: Statement.Fragment) =>
  sql`(${message}.role = ${ROLE.interaction}
    AND json_extract(${message}.message_json, '$.from.source') IN ('agent', 'workflow', 'tool')
    AND json_extract(${message}.message_json, '$.from_chat') IS NULL
    AND json_extract(${message}.message_json, '$.sent_from') IS NULL)`

export const ownMessageThisTurn = (
  sql: SqlClient.SqlClient,
  runId: string
): Effect.Effect<string | undefined, WorkStoreError, never> =>
  Effect.gen(function* () {
    const inTurn = yield* sql<{ readonly message_id: string }>`
      SELECT message.message_id FROM chat_runs AS run
      JOIN session_messages AS turn ON turn.session_id = run.session_id
        AND turn.message_id = json_extract(run.metadata_json, '$.turn_id')
      JOIN session_messages AS message ON message.session_id = run.session_id
        AND message.seq >= turn.seq
      WHERE run.run_id = ${runId} AND ${ownerWordsSql(sql, sql`message`)}
      ORDER BY message.seq DESC LIMIT 1
    `
    if (inTurn[0] !== undefined) return inTurn[0].message_id
    const delivered = yield* sql<{ readonly message_id: string }>`
      SELECT message.message_id FROM chat_runs AS run
      JOIN session_messages AS turn ON turn.session_id = run.session_id
        AND turn.message_id = json_extract(run.metadata_json, '$.turn_id')
      JOIN session_messages AS message ON message.session_id = run.session_id
        AND message.seq < turn.seq
      WHERE run.run_id = ${runId}
        AND json_extract(run.metadata_json, '$.run_context.origin.kind') = 'chat'
        AND json_extract(run.metadata_json, '$.run_context.origin.session_id') = run.session_id
        AND ${deliveredSql(sql, sql`turn`)}
        AND ${ownerWordsSql(sql, sql`message`)}
        AND NOT EXISTS (
          SELECT 1 FROM session_messages AS between_
          WHERE between_.session_id = run.session_id
            AND between_.role IN (${ROLE.user}, ${ROLE.interaction})
            AND between_.seq > message.seq AND between_.seq <= turn.seq
            AND NOT ${deliveredSql(sql, sql`between_`)}
        )
      ORDER BY message.seq DESC LIMIT 1
    `
    return delivered[0]?.message_id
  }).pipe(
    Effect.mapError((cause) => workError("storage", "Could not read the person's message", cause))
  )

export const recordPermissionOfferInTransaction = Effect.fn("PermissionOffer.record")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly questionId: string
    readonly runId: string
    readonly offer: PermissionOfferRecord
  }) {
    const { sql, offer } = options
    const runs = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM chat_runs WHERE run_id = ${options.runId}
    `.pipe(Effect.mapError((cause) => workError("storage", "Could not read the asking Run", cause)))
    const sessionId = runs[0]?.session_id
    if (sessionId === undefined) return yield* workError("not_found", "The asking Run is gone")
    const messageId =
      offer.source.kind === OFFER_SOURCE.message
        ? yield* ownMessageThisTurn(sql, options.runId)
        : undefined
    if (offer.source.kind === OFFER_SOURCE.message && messageId === undefined)
      return yield* workError(
        "invalid",
        "A permission is offered only after the person's own message in this turn"
      )
    const toolName =
      offer.change.kind === PERMISSION_CHANGE.tool || offer.change.kind === PERMISSION_CHANGE.site
        ? offer.change.tool
        : null
    yield* sql`UPDATE run_questions
      SET permission_offer_json = json_object(
        'session_id', ${sessionId},
        'tool_name', ${toolName},
        'server_name', ${offer.serverName},
        'change', json(${changeJson(offer.change)}),
        'source_kind', ${offer.source.kind},
        'source_message_id', ${messageId ?? null},
        'choices', json(${JSON.stringify(offer.choices)}),
        'decision', NULL,
        'settled_at', NULL
      )
      WHERE question_id = ${options.questionId}`.pipe(
      Effect.mapError((cause) => workError("storage", "Could not record the offer", cause))
    )
  }
)

export const offerAnswerMisfit = (answer: StoredResolveAnswer): string | undefined =>
  answer.kind === RUN_QUESTION_ANSWER.choice || answer.kind === RUN_QUESTION_ANSWER.dismiss
    ? undefined
    : "A permission offer takes one of its choices, or Not now"

const fail = (message: string) => (cause: unknown) => workError("storage", message, cause)

export const settlePermissionOfferInTransaction = Effect.fn("PermissionOffer.settle")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly questionId: string
    readonly answer: StoredResolveAnswer
    readonly now: string
  }) {
    const { sql, now } = options
    const rows = yield* sql<{ readonly permission_offer_json: string }>`
      SELECT permission_offer_json
      FROM run_questions
      WHERE question_id = ${options.questionId}
        AND permission_offer_json IS NOT NULL
        AND json_extract(permission_offer_json, '$.decision') IS NULL`.pipe(
      Effect.mapError(fail("Could not read the offer"))
    )
    const raw = rows[0]
    if (raw === undefined) return
    const offer = yield* decodeJson(StoredPermissionOfferSchema, raw.permission_offer_json).pipe(
      Effect.mapError((cause) => workError("storage", "Stored offer is corrupt", cause))
    )
    const answer = options.answer
    const chosen =
      answer.kind === RUN_QUESTION_ANSWER.choice
        ? offer.choices.find((choice) => choice.id === answer.choice_id)
        : undefined
    if (answer.kind === RUN_QUESTION_ANSWER.choice && chosen === undefined)
      return yield* workError("invalid", "That scope was not offered")
    if (chosen !== undefined)
      yield* saveChange({
        sql,
        change: offer.change,
        chosen,
        questionId: options.questionId,
        serverName: offer.server_name
      })
    yield* sql`UPDATE run_questions
      SET permission_offer_json = json_set(
        permission_offer_json,
        '$.decision', ${chosen?.id ?? "no"},
        '$.settled_at', ${now}
      )
      WHERE question_id = ${options.questionId}`.pipe(
      Effect.mapError(fail("Could not settle the offer"))
    )
  }
)

const saveChange = Effect.fn("PermissionOffer.saveChange")(function* (input: {
  readonly sql: SqlClient.SqlClient
  readonly change: PermissionChange
  readonly chosen: OfferChoice
  readonly questionId: string
  readonly serverName: string | null
}) {
  const { sql, change, chosen } = input
  const source = { kind: "offer", questionId: input.questionId } as const
  if (change.kind === PERMISSION_CHANGE.mode) {
    if (chosen.principal?.startsWith("chat:") !== true) return
    const sessionId = chosen.principal.slice("chat:".length)
    yield* sql`UPDATE sessions
      SET metadata = json_set(COALESCE(metadata, '{}'), '$.approval_mode', ${change.mode})
      WHERE session_id = ${sessionId}`.pipe(
      Effect.mapError(fail("Could not change the chat's approval mode"))
    )
    return
  }
  const list = offerChoiceList(chosen)
  if (list === undefined) return
  if (change.kind === PERMISSION_CHANGE.rule) {
    yield* changeRuleInTransaction(sql, {
      ruleId: change.ruleId,
      decision: change.decision,
      source,
      list
    }).pipe(
      Effect.mapError((cause) =>
        cause.reason === STORE_REASON.not_found
          ? workError("not_found", "That rule is gone. Nothing changed.", cause)
          : workError("storage", "Could not change the permission", cause)
      )
    )
    return
  }
  if (
    change.kind === PERMISSION_CHANGE.path &&
    change.decision === PERMISSION_RULE_DECISION.never
  ) {
    yield* settleGone(
      saveRuleInTransaction(sql, {
        subject: { kind: "path", path: change.path, access: change.access },
        list,
        decision: "never",
        source
      })
    )
    return
  }
  if (change.kind === PERMISSION_CHANGE.words) {
    yield* settleGone(
      saveWordsInTransaction(sql, {
        text: change.text,
        list,
        decision: change.decision,
        rules: change.rules ?? [],
        source,
        replaces: { kind: WORDS_RULE_REPLACES.nothing }
      })
    )
    return
  }
  const subjects = allowSubjects(change, input.serverName)
  if (subjects !== undefined) {
    yield* settleGone(saveAllowsInTransaction(sql, { subjects, list, source }))
    return
  }
  if (change.kind !== PERMISSION_CHANGE.tool) return
  yield* settleGone(
    saveRuleInTransaction(sql, {
      subject: { kind: "tool", tool: change.tool, server: input.serverName },
      list,
      decision: ruleOfSetting(change.decision),
      source
    })
  )
})

const settleGone = <A, R>(save: Effect.Effect<A, PermissionRulesError, R>) =>
  save.pipe(
    Effect.catchIf(
      (cause) => cause.reason === STORE_REASON.not_found,
      () => Effect.void
    ),
    Effect.mapError(fail("Could not save the permission"))
  )
