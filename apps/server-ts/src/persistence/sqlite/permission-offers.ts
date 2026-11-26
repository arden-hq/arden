import { STORE_REASON } from "../errors.js"
import { RUN_QUESTION_ANSWER } from "@arden-hq/protocol/runs"
import type { StoredResolveAnswer } from "../runs/stored-question.js"
import { PERMISSION_RULE_DECISION, WORDS_RULE_REPLACES } from "@arden-hq/protocol/permissions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import type { SqlClient, Statement } from "effect/unstable/sql"
import {
  PERMISSION_CHANGE,
  OFFER_SOURCE,
  OfferChoiceSchema,
  PermissionChangeSchema,
  allowSubjects,
  changeJson,
  offerChoiceList,
  type OfferChoice,
  type PermissionChange,
  type PermissionOfferRecord
} from "../permissions/offer.js"
import {
  changeRuleInTransaction,
  saveAllowsInTransaction,
  saveRuleInTransaction,
  saveWordsInTransaction
} from "./permission-rules.js"
import { ruleOfSetting, type PermissionRulesError } from "../permissions/rules.js"
import { decodeJson } from "./json.js"
import { ownerWordsSql } from "./transcript-owner-messages.js"
import { workError } from "./work-records.js"
import type { WorkStoreError } from "../work/store.js"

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

const deliveredSql = (sql: SqlClient.SqlClient, message: Statement.Fragment): Statement.Fragment =>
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
