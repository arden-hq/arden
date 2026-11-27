import type { SqlError } from "effect/unstable/sql/SqlError"
import type { StandingRuleList } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Option, Schema } from "effect"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { SIGNAL_SOURCE_IDS } from "@arden-hq/protocol/signals"
import { SOURCE_KIND } from "@arden-hq/protocol/spaces/work"
import { SqlClient, type Statement } from "effect/unstable/sql"
import {
  type ApprovalMode,
  AUTOMATION_APPROVAL,
  DEFAULT_APPROVAL_MODE,
  INHERITED_MODE,
  narrowerApprovalMode,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT,
  SESSION_PERMISSION
} from "@arden-hq/protocol/permissions"
import { type RuleSavedIn, RuleSavedInSchema } from "@arden-hq/protocol/effect/runs"

import type { TaskSourceRecord } from "../work/task-record.js"
import {
  APPROVAL_SOURCE,
  type ApprovalSource,
  approvalSources,
  type SingleApprovalSource
} from "../../execution/approval-source.js"
import {
  ApprovalModeSchema,
  ApprovalPolicyError,
  ApprovalPolicyStore,
  type ApprovalReviewRecord,
  type SessionPermission
} from "../permissions/approval-policy.js"
import {
  COMMAND_TOOL,
  CommandGrantApprovalDataSchema,
  WordsGrantApprovalDataSchema
} from "../permissions/command-policy.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { JsonObjectSchema } from "../json.js"
import {
  PermissionStore,
  PermissionStoreError,
  type PermissionStoreOperation
} from "../permissions/store.js"
import { REVIEW_BREAKER, reviewEnding, type ReviewEnding } from "../../execution/review.js"
import { RUN_AUTHORITY_STATE, runAuthorityState, type RunAuthorityState } from "./run-context.js"
import { RunCapabilitySchema } from "../../execution/policy.js"
import { VAULT_USE_KEY_TOOL, VaultKeyApprovalDataSchema } from "../../credentials/vault-keys.js"
import {
  allowSubjects,
  changeJson,
  commandSubjects,
  type OfferHistory,
  PERMISSION_CHANGE,
  type PermissionChange
} from "../permissions/offer.js"
import {
  allowsSave,
  defaultModeSql,
  readDefaultApprovalMode,
  saveAllowsInTransaction,
  writeDefaultApprovalMode
} from "./permission-rules.js"
import { decisionLineageSql } from "../schema/decision-visibility.js"
import { disposableForkSql } from "../schema/fork-disposition.js"
import { eventThreadLiveSql } from "./events.js"
import { isUserAutomationPurpose } from "../job-classification.js"
import { mcpSource, parseMcpSource } from "../../mcp/naming.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { ownRuleList } from "../../execution/rules.js"
import { ownerPolicy, readWorkOwner } from "./automation-rows.js"
import { readRunAuthority, storedAuthority } from "./run-authority.js"
import { rootOf, type RunAuthority } from "../../execution/authority.js"
import { toolGrantSubject } from "../permissions/tool-grant.js"
import {
  type ConnectionItem,
  type ConnectionItemsReport,
  ConnectionItemStore,
  ConnectionItemStoreError
} from "../connections/store.js"
import {
  type RuleList,
  type RuleSource,
  type RuleSubject,
  wordsRuleText
} from "../permissions/rules.js"
import { workError } from "./work-records.js"

const noApprovalForAuthority = Effect.fn("ApprovalPolicy.noApprovalForAuthority")(function* (
  sql: SqlClient.SqlClient,
  authority: RunAuthority
) {
  for (const source of approvalSources(authority.approval.follows)) {
    if (source.kind !== APPROVAL_SOURCE.chat) continue
    const rows = yield* sql<{ readonly disposable: number }>`SELECT EXISTS(
        SELECT 1 FROM session_fork_requests fork
        WHERE fork.child_session_id = ${source.session_id}
          AND ${sql.literal(disposableForkSql("fork"))}
      ) AS disposable`
    if (rows[0]?.disposable === 1) return true
  }
  return false
})

export const noApprovalForRun = Effect.fn("ApprovalPolicy.noApprovalForRun")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  currentAuthority?: RunAuthority
) {
  const authority = currentAuthority ?? (yield* readRunAuthority(sql, runId))
  if (authority !== undefined && (yield* noApprovalForAuthority(sql, authority))) return true
  const runs = yield* sql<{
    readonly session_id: string
    readonly session_type: string
    readonly disposable: number
  }>`
    SELECT run.session_id, session.session_type, EXISTS(
      SELECT 1 FROM session_fork_requests AS fork
      WHERE fork.child_session_id = run.session_id
        AND ${sql.literal(disposableForkSql("fork"))}
    ) AS disposable FROM chat_runs AS run
    JOIN sessions AS session ON session.session_id = run.session_id
    WHERE run.run_id = ${runId}`
  const run = runs[0]
  if (run === undefined) return false
  if (run.disposable === 1) return true
  if (run.session_type !== SESSION_TYPE.agent) return false
  const lineage = yield* sql.unsafe<{
    readonly session_id: string
    readonly session_type: string
    readonly edge_valid: number
  }>(decisionLineageSql("?"), [run.session_id])
  const invalidDelegation =
    lineage.length === 0 ||
    lineage.every((node) => node.session_type === SESSION_TYPE.agent) ||
    lineage.some((node) => node.edge_valid !== 1)
  if (invalidDelegation) return false
  const sessionIds = lineage.map((node) => node.session_id)
  if (sessionIds.length === 0) return false
  const rows = yield* sql<{ readonly disposable: number }>`SELECT EXISTS(
      SELECT 1 FROM session_fork_requests AS fork
      WHERE fork.child_session_id IN ${sql.in(sessionIds)}
        AND ${sql.literal(disposableForkSql("fork"))}
    ) AS disposable`
  return rows[0]?.disposable === 1
})

const approvalPolicyStorage = (cause: unknown) =>
  cause instanceof ApprovalPolicyError
    ? cause
    : new ApprovalPolicyError({
        reason: "storage",
        message: "Could not read or update permission settings",
        cause
      })
const inheritedMode = (approval_mode: ApprovalMode): SessionPermission => ({
  kind: "inherited",
  mode: { kind: INHERITED_MODE.set, approval_mode }
})
const MODE_UNSET: SessionPermission = { kind: "inherited", mode: { kind: INHERITED_MODE.unset } }
const invalid = (message: string) => new ApprovalPolicyError({ reason: "invalid", message })

export const makeApprovalPolicyStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): ApprovalPolicyStore["Service"] => {
  const sql = writer.sql
  const session = Effect.fn("ApprovalPolicy.session")(function* (sessionId: string) {
    const rows = yield* sql<{
      readonly session_type: string
      readonly origin_automation_id: string | null
      readonly parent_session_id: string | null
      readonly mode: string | null
      readonly disposable: number
    }>`SELECT s.session_type, s.origin_automation_id, s.parent_session_id,
      COALESCE(json_extract(s.metadata, '$.approval_mode'), (SELECT COALESCE(
        json_extract(r.metadata_json, '$.run_policy.approval_mode'),
        CASE WHEN json_extract(r.metadata_json, '$.run_policy.auto_approve') = 1 THEN 'allow' ELSE 'ask' END)
        FROM chat_runs r WHERE r.session_id = s.session_id ORDER BY r.started_at DESC, r.run_id DESC LIMIT 1),
        ${defaultModeSql(sql)}) AS mode,
      EXISTS(SELECT 1 FROM session_fork_requests fork
        WHERE fork.child_session_id = s.session_id
          AND ${sql.literal(disposableForkSql("fork"))}) AS disposable
      FROM sessions s
      WHERE s.session_id = ${sessionId}`
    const row = rows[0]
    if (!row)
      return yield* new ApprovalPolicyError({ reason: "not_found", message: "Chat not found" })
    if (row.disposable === 1) return inheritedMode("ask")
    const owner =
      row.origin_automation_id === null
        ? undefined
        : yield* readWorkOwner(sql, row.origin_automation_id)
    if (owner?.kind === JOB_SUBJECT_KIND.automation && isUserAutomationPurpose(owner.purpose)) {
      const mode = yield* Schema.decodeUnknownEffect(ApprovalModeSchema)(
        row.mode ?? DEFAULT_APPROVAL_MODE
      )
      if (row.parent_session_id !== null) return inheritedMode(mode)
      return yield* chatPermission(mode)
    }
    if (row.origin_automation_id !== null) {
      if (owner === undefined)
        return yield* invalid("Automation permission settings are unavailable")
      const job = ownerPolicy(owner)
      return {
        kind: "automation" as const,
        automation_id: row.origin_automation_id,
        tool_scope: job.toolScope,
        approval:
          job.approval.kind === AUTOMATION_APPROVAL.space
            ? { kind: AUTOMATION_APPROVAL.space, approval_mode: yield* spaceDefaultMode() }
            : { kind: AUTOMATION_APPROVAL.own, auto_approve: job.approval.autoApprove }
      }
    }
    if (row.session_type !== SESSION_TYPE.chat) {
      if (row.session_type !== SESSION_TYPE.agent) return MODE_UNSET
      const [latest] = yield* sql<{ readonly run_id: string }>`
        SELECT run_id FROM chat_runs WHERE session_id = ${sessionId}
        ORDER BY started_at DESC, run_id DESC LIMIT 1
      `
      if (latest === undefined) return MODE_UNSET
      const authority = yield* readRunAuthority(sql, latest.run_id)
      if (authority === undefined) return MODE_UNSET
      const current = yield* live({ runId: latest.run_id, authority })
      return current.state === RUN_AUTHORITY_STATE.active ? inheritedMode(current.mode) : MODE_UNSET
    }
    const mode = yield* Schema.decodeUnknownEffect(ApprovalModeSchema)(
      row.mode ?? DEFAULT_APPROVAL_MODE
    )
    return yield* chatPermission(mode)
  }, Effect.mapError(approvalPolicyStorage))

  const setSession = Effect.fn("ApprovalPolicy.setSession")(function* (input: {
    readonly sessionId: string
    readonly mode: typeof ApprovalModeSchema.Type
  }) {
    const mode = yield* Schema.decodeUnknownEffect(ApprovalModeSchema)(input.mode).pipe(
      Effect.mapError(() => invalid("Invalid approval mode"))
    )
    return yield* writer.transact(
      Effect.gen(function* () {
        const current = yield* session(input.sessionId)
        if (current.kind !== SESSION_PERMISSION.chat)
          return yield* invalid("Permissions are managed by this Chat's owner")
        yield* sql`UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.approval_mode', ${mode})
          WHERE session_id = ${input.sessionId}`
        return yield* session(input.sessionId)
      })
    )
  }, Effect.mapError(approvalPolicyStorage))

  const live = Effect.fn("ApprovalPolicy.live")(function* (input: {
    readonly runId: string
    readonly authority: RunAuthority
  }) {
    const follows = input.authority.approval.follows
    const key = input.authority.owns.automation_id
    const rows = yield* sql<{ readonly state: RunAuthorityState }>`
      SELECT ${runAuthorityState(sql, sql`r.metadata_json`, sql`r.run_id`, sql`r.session_id`)} AS state
      FROM chat_runs r WHERE r.run_id = ${input.runId}`
    const row = rows[0]
    if (!row)
      return yield* new ApprovalPolicyError({ reason: "not_found", message: "Run not found" })
    const owner =
      key !== null && ["automation", "task_worker"].includes(rootOf(input.authority.actor))
        ? yield* readWorkOwner(sql, key)
        : undefined
    const mode = yield* currentMode(follows)
    const noApproval = yield* noApprovalForRun(sql, input.runId, input.authority)
    const currentScope =
      owner === undefined ||
      (owner.kind === JOB_SUBJECT_KIND.automation && isUserAutomationPurpose(owner.purpose))
        ? undefined
        : yield* Schema.decodeUnknownEffect(RunCapabilitySchema)(ownerPolicy(owner).toolScope)
    return { state: row.state, mode, noApproval, currentScope }
  }, Effect.mapError(approvalPolicyStorage))

  const storedMode = (setting: Statement.Fragment, fallback: string) =>
    sql<{ readonly mode: string | null }>`SELECT ${setting} AS mode`.pipe(
      Effect.flatMap((rows) =>
        Schema.decodeUnknownEffect(ApprovalModeSchema)(rows[0]?.mode ?? fallback)
      )
    )

  const spaceDefaultMode = () => storedMode(defaultModeSql(sql), DEFAULT_APPROVAL_MODE)

  const sourceMode = Effect.fn("ApprovalPolicy.sourceMode")(function* (
    source: SingleApprovalSource
  ) {
    switch (source.kind) {
      case APPROVAL_SOURCE.chat:
        return yield* storedMode(
          sql`COALESCE((SELECT json_extract(metadata, '$.approval_mode') FROM sessions
            WHERE session_id = ${source.session_id}), ${defaultModeSql(sql)})`,
          defaultMode(source)
        )
      case APPROVAL_SOURCE.space_thread:
        return yield* spaceDefaultMode()
      case APPROVAL_SOURCE.automation: {
        const owner = yield* readWorkOwner(sql, source.automation_id)
        if (owner === undefined) return yield* storedMode(sql`NULL`, defaultMode(source))
        const { approval } = ownerPolicy(owner)
        if (approval.kind === AUTOMATION_APPROVAL.space) return yield* spaceDefaultMode()
        return approval.autoApprove ? ("allow" as const) : ("ask" as const)
      }
    }
  })

  const currentMode = Effect.fn("ApprovalPolicy.currentMode")(function* (follows: ApprovalSource) {
    const modes = yield* Effect.forEach(approvalSources(follows), sourceMode)
    return modes.reduce(narrowerApprovalMode)
  })

  const refusedCalls = Effect.fn("ApprovalPolicy.refusedCalls")(function* (input: {
    readonly runId: string
    readonly toolName: string
  }) {
    const rows = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM tool_calls
      WHERE run_id = ${input.runId} AND tool_name = ${input.toolName}
        AND json_extract(result_json, '$.host.refusal') IS NOT NULL`
    return rows[0]?.count ?? 0
  }, Effect.mapError(approvalPolicyStorage))

  const reviewEndings = Effect.fn("ApprovalPolicy.reviewEndings")(function* (runId: string) {
    const rows = yield* sql<{
      readonly decision: string
      readonly decided_by: string
      readonly answer: string | null
    }>`SELECT review.decision, review.decided_by, card.status AS answer
      FROM approval_reviews AS review
      LEFT JOIN pending_approvals AS card
        ON card.run_id = review.run_id AND card.tool_call_id = review.tool_call_id
      WHERE review.run_id = ${runId}
      ORDER BY review.reviewed_at DESC, review.tool_call_id DESC
      LIMIT ${REVIEW_BREAKER.window}`
    return rows.flatMap((row): ReadonlyArray<ReviewEnding> => {
      const ending = reviewEnding(row.decision, row.decided_by, row.answer)
      return ending === undefined ? [] : [ending]
    })
  }, Effect.mapError(approvalPolicyStorage))

  const recordReview = Effect.fn("ApprovalPolicy.recordReview")(function* (
    record: ApprovalReviewRecord
  ) {
    const at = DateTime.formatIso(yield* DateTime.now)
    const { outcome } = record
    const assessment = "assessment" in outcome ? outcome.assessment : undefined
    const flag = (value: boolean | undefined) => (value === undefined ? null : Number(value))
    yield* writer.run(
      sql`INSERT OR REPLACE INTO approval_reviews (
        run_id, tool_call_id, session_id, tool_name, reviewed_at, rung, model_id,
        decision, decided_by, verdict, risk, user_authorization, authorization_source,
        policy_category, narrowly_scoped, malicious_prompt_injection, abbreviated, rationale
      ) VALUES (
        ${record.runId}, ${record.toolCallId}, ${record.sessionId}, ${record.toolName}, ${at},
        ${record.rung}, ${record.modelId ?? null}, ${outcome.decision}, ${outcome.decided_by},
        ${assessment?.verdict ?? null}, ${assessment?.risk ?? null},
        ${assessment?.authorization ?? null}, ${assessment?.authorization_source ?? null},
        ${assessment?.policy_category ?? null}, ${flag(assessment?.narrowly_scoped)},
        ${flag(assessment?.malicious_prompt_injection)}, ${flag(assessment?.abbreviated)},
        ${assessment?.rationale ?? null}
      )`
    )
  }, Effect.mapError(approvalPolicyStorage))

  const mainMode = Effect.fn("ApprovalPolicy.defaultMode")(function* () {
    return yield* readDefaultApprovalMode(sql)
  }, Effect.mapError(approvalPolicyStorage))

  const setMainMode = Effect.fn("ApprovalPolicy.setDefaultMode")(function* (mode: ApprovalMode) {
    const valid = yield* Schema.decodeUnknownEffect(ApprovalModeSchema)(mode).pipe(
      Effect.mapError(() => invalid("Invalid approval mode"))
    )
    yield* writer.run(writeDefaultApprovalMode(sql, valid))
    return valid
  }, Effect.mapError(approvalPolicyStorage))

  return ApprovalPolicyStore.of({
    session,
    setSession,
    defaultMode: mainMode,
    setDefaultMode: setMainMode,
    live,
    refusedCalls,
    reviewEndings,
    recordReview
  })
}

const defaultMode = (follows: SingleApprovalSource): string => {
  switch (follows.kind) {
    case APPROVAL_SOURCE.chat:
    case APPROVAL_SOURCE.space_thread:
      return DEFAULT_APPROVAL_MODE
    case APPROVAL_SOURCE.automation:
      return "ask"
  }
}

const chatPermission = (mode: typeof ApprovalModeSchema.Type) =>
  Effect.succeed({ kind: "chat" as const, approval_mode: mode })

export const assertItemEvidence = Effect.fn("Work.assertItemEvidence")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly proposalId: string | undefined
    readonly sources: ReadonlyArray<TaskSourceRecord>
  }
) {
  const items = options.sources.flatMap((source) =>
    source.kind === SOURCE_KIND.connection_item ? [source] : []
  )
  if (items.length === 0) return
  for (const source of items) {
    if (source.revision !== source.item_id)
      return yield* workError(
        "invalid",
        "Cite a connection item with revision equal to its item_id"
      )
    const stored = yield* sql`SELECT 1 FROM connection_items WHERE item_id = ${source.item_id}`
    if (stored.length === 0)
      return yield* workError("invalid", "That item is not stored, so it cannot be evidence")
  }
  const taken = yield* threadTaken(sql, {
    itemIds: items.map((source) => source.item_id),
    exceptProposal: options.proposalId
  })
  if (taken)
    return yield* workError(
      "conflict",
      "This thread is already a Task, an open offer, or an offer the person skipped; do not offer it again"
    )
})

export const threadTaken = (
  sql: SqlClient.SqlClient,
  options: { readonly itemIds: ReadonlyArray<string>; readonly exceptProposal: string | undefined }
): Effect.Effect<boolean, SqlError, never> =>
  sql`
    WITH cited_threads AS (
      SELECT DISTINCT item.source, item.account, item.thread_key FROM connection_item_threads AS item
      WHERE item.item_id IN (SELECT value FROM json_each(${JSON.stringify(options.itemIds)}))
    ), thread_items AS (
      SELECT item.item_id FROM connection_item_threads AS item
      JOIN cited_threads AS thread ON thread.source = item.source
        AND thread.account = item.account AND thread.thread_key = item.thread_key
    )
    SELECT 1 FROM task_proposals AS proposal
    WHERE proposal.proposal_id != ${options.exceptProposal ?? ""}
      AND proposal.settlement_client_id IS NOT 'item_move'
      AND (EXISTS (SELECT 1 FROM json_each(proposal.sources_json) AS cited
          WHERE json_extract(cited.value, '$.kind') = 'connection_item'
            AND json_extract(cited.value, '$.item_id') IN (SELECT item_id FROM thread_items))
        OR EXISTS (SELECT 1 FROM cited_threads AS thread
          WHERE thread.source = json_extract(proposal.signal_json, '$.source')
            AND thread.account = json_extract(proposal.signal_json, '$.account')
            AND thread.thread_key = json_extract(proposal.signal_json, '$.thread_key')))
    UNION ALL
    SELECT 1 FROM space_task_sources AS cited JOIN space_tasks AS task ON task.item_id = cited.item_id
    WHERE task.status != 'cancelled'
      AND json_extract(cited.source, '$.kind') = 'connection_item'
      AND json_extract(cited.source, '$.item_id') IN (SELECT item_id FROM thread_items)
    LIMIT 1`.pipe(Effect.map((rows) => rows.length > 0))

interface ItemRow {
  readonly item_id: string
  readonly source: string
  readonly account: string
  readonly external_id: string
  readonly thread_key: string
  readonly title: string
  readonly sender: string | null
  readonly received_at: string
  readonly snippet: string
  readonly fetched_at: string
  readonly detail: string | null
}

const decodeDetail = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))

export const itemDetailOf = (detail: string | null): ConnectionItem["detail"] =>
  detail === null ? undefined : Option.getOrUndefined(decodeDetail(detail))

const failure =
  (operation: ConnectionItemStoreError["operation"], message: string) =>
  (cause: unknown): ConnectionItemStoreError =>
    cause instanceof ConnectionItemStoreError
      ? cause
      : new ConnectionItemStoreError({ operation, reason: "storage", message, cause })

const project = (row: ItemRow): ConnectionItem => ({
  itemId: row.item_id,
  source: row.source,
  account: row.account,
  externalId: row.external_id,
  threadKey: row.thread_key,
  title: row.title,
  sender: row.sender ?? undefined,
  receivedAt: row.received_at,
  snippet: row.snippet,
  detail: itemDetailOf(row.detail),
  fetchedAt: row.fetched_at
})

export const makeConnectionItemStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): ConnectionItemStore["Service"] => {
  const sql = writer.sql
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))

  const cursor: ConnectionItemStore["Service"]["cursor"] = (source, account) =>
    reader<{
      readonly cursor: string | null
      readonly poll_after: string | null
      readonly since: string | null
    }>`
      SELECT cursor, poll_after, since FROM connection_cursors WHERE source = ${source} AND account = ${account}`.pipe(
      Effect.map((rows) => {
        const row = rows[0]
        return row === undefined
          ? undefined
          : {
              cursor: row.cursor ?? undefined,
              pollAfter: row.poll_after ?? undefined,
              since: row.since ?? undefined
            }
      }),
      Effect.mapError(failure("cursor", "Could not read the fetch cursor"))
    )

  const threadOwned: ConnectionItemStore["Service"]["threadOwned"] = (input) =>
    reader`SELECT 1 FROM event_threads AS mapped WHERE mapped.source = ${input.source}
      AND mapped.account = ${input.account} AND mapped.thread_key = ${input.threadKey}
      AND ${eventThreadLiveSql(reader, "mapped")}`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(failure("read", "Could not read the thread"))
    )

  const saveFetch: ConnectionItemStore["Service"]["saveFetch"] = Effect.fn(
    "ConnectionItems.saveFetch"
  )(
    function* (input) {
      const ids = yield* Effect.forEach(input.items, () => nextId)
      return yield* writer.transact(
        Effect.gen(function* () {
          const at = yield* now
          let inserted = 0
          for (const [index, item] of input.items.entries()) {
            const rows = yield* sql`INSERT INTO connection_items (item_id, source, account,
              external_id, thread_key, title, sender, received_at, snippet, detail, fetched_at)
              VALUES (${`item_${ids[index]}`}, ${input.source}, ${input.account}, ${item.externalId},
                ${item.threadKey}, ${item.title}, ${item.sender ?? null}, ${item.receivedAt},
                ${item.snippet}, ${item.detail === undefined ? null : JSON.stringify(item.detail)},
                ${at})
              ON CONFLICT(source, account, external_id) DO NOTHING RETURNING item_id`
            for (const row of rows)
              yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key)
                VALUES (${row.item_id}, ${input.source}, ${input.account}, ${item.threadKey})
                ON CONFLICT(item_id) DO NOTHING`
            inserted += rows.length
          }
          yield* sql`INSERT INTO connection_cursors (source, account, cursor, poll_after, polled_at, since,
              watched_from)
            VALUES (${input.source}, ${input.account}, ${input.cursor ?? null}, ${input.pollAfter ?? null}, ${at},
              ${input.since ?? null}, ${at})
            ON CONFLICT(source, account) DO UPDATE SET cursor = excluded.cursor,
              poll_after = excluded.poll_after, polled_at = excluded.polled_at, since = excluded.since`
          return { inserted }
        })
      )
    },
    Effect.mapError(failure("fetch", "Could not save fetched items"))
  )

  const get: ConnectionItemStore["Service"]["get"] = (itemId) =>
    reader<ItemRow>`SELECT * FROM connection_items WHERE item_id = ${itemId}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : project(rows[0]))),
      Effect.mapError(failure("read", "Could not read the item"))
    )

  const availability: ConnectionItemStore["Service"]["availability"] = Effect.fn(
    "ConnectionItems.availability"
  )(function* (itemId) {
    return yield* writer
      .snapshot(
        Effect.gen(function* () {
          const item = yield* get(itemId)
          if (item !== undefined) return { kind: "available", item } as const
          const known =
            yield* reader`SELECT 1 FROM connection_item_threads WHERE item_id = ${itemId}`
          return known.length > 0 ? ({ kind: "expired" } as const) : ({ kind: "unknown" } as const)
        })
      )
      .pipe(Effect.mapError(failure("read", "Could not resolve the item identity")))
  })

  const recent: ConnectionItemStore["Service"]["recent"] = (since, limit) =>
    reader<ItemRow>`SELECT * FROM connection_items WHERE fetched_at >= ${since}
      ORDER BY received_at DESC, item_id LIMIT ${limit}`.pipe(
      Effect.map((rows) => rows.map(project)),
      Effect.mapError(failure("read", "Could not read recent items"))
    )

  const report: ConnectionItemStore["Service"]["report"] = Effect.fn("ConnectionItems.report")(
    function* (since) {
      const counts = yield* reader<{
        readonly source: string
        readonly fetched: number
      }>`SELECT source, SUM(fetched_at >= ${since}) AS fetched
        FROM connection_items GROUP BY source`
      const offers = yield* reader<{
        readonly offered: number | null
        readonly started: number | null
        readonly skipped: number | null
      }>`SELECT SUM(proposal.status = 'offered') AS offered,
          SUM(proposal.status = 'accepted') AS started,
          SUM(proposal.status = 'rejected' AND proposal.settlement_client_id IS NOT 'item_move') AS skipped
        FROM task_proposals AS proposal
        WHERE proposal.created_at >= ${since}
          AND EXISTS (SELECT 1 FROM json_each(proposal.sources_json) AS cited
            WHERE json_extract(cited.value, '$.kind') = 'connection_item')`
      const fetched = new Map(counts.map((row) => [row.source, row.fetched]))
      return {
        since,
        sources: [...new Set([...SIGNAL_SOURCE_IDS, ...fetched.keys()])].map((source) => ({
          source,
          fetched: fetched.get(source) ?? 0
        })),
        offers: {
          offered: offers[0]?.offered ?? 0,
          started: offers[0]?.started ?? 0,
          skipped: offers[0]?.skipped ?? 0
        }
      } satisfies ConnectionItemsReport
    },
    Effect.mapError(failure("report", "Could not count items"))
  )

  const prune: ConnectionItemStore["Service"]["prune"] = (before) =>
    writer
      .transact(sql`DELETE FROM connection_items WHERE fetched_at < ${before} RETURNING item_id`)
      .pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(failure("prune", "Could not remove old items"))
      )

  return ConnectionItemStore.of({
    cursor,
    threadOwned,
    saveFetch,
    get,
    availability,
    recent,
    report,
    prune
  })
}

type StandingPrincipal = `space:${string}` | `automation:${string}` | "global" | "system"

const principalOf = (list: RuleList): StandingPrincipal => {
  switch (list.kind) {
    case PERMISSION_RULE_LIST.space:
      return `space:${list.spaceId}`
    case PERMISSION_RULE_LIST.automation:
      return `automation:${list.automationId}`
    case PERMISSION_RULE_LIST.global:
    case PERMISSION_RULE_LIST.system:
      return list.kind
  }
}

export interface ApprovalPermissionContext {
  readonly principal: StandingPrincipal
  readonly places: ReadonlyArray<RuleSavedIn>
  readonly mcp: {
    readonly serverName: string
    readonly source: string
    readonly serverUpdatedAt: string
  } | null
}

const LEGACY_COMMAND_PRINCIPAL = "command:global"

export const cardRuleList = (input: {
  readonly asked: unknown
  readonly now: RuleList | undefined
  readonly picked: StandingRuleList | undefined
}): RuleList | undefined => {
  const { now, picked } = input
  if (now === undefined) return undefined
  if (input.asked === LEGACY_COMMAND_PRINCIPAL)
    return picked === PERMISSION_RULE_LIST.space ? undefined : { kind: "global" }
  if (input.asked !== principalOf(now)) return undefined
  switch (now.kind) {
    case PERMISSION_RULE_LIST.space:
      return picked === PERMISSION_RULE_LIST.global ? { kind: "global" } : now
    case PERMISSION_RULE_LIST.global:
      return picked === PERMISSION_RULE_LIST.space ? undefined : now
    case PERMISSION_RULE_LIST.system:
    case PERMISSION_RULE_LIST.automation:
      if (picked === PERMISSION_RULE_LIST.global) return { kind: "global" }
      return picked === undefined ? now : undefined
  }
}

export const ruleSavedInSql = (
  sql: SqlClient.SqlClient,
  list: { readonly kind: Statement.Fragment; readonly spaceId: Statement.Fragment }
): Statement.Fragment => sql`(CASE ${list.kind}
  WHEN 'space' THEN json_object('kind', 'space', 'name',
    COALESCE((SELECT name FROM spaces WHERE space_id = ${list.spaceId}), ''))
  WHEN 'system' THEN json_object('kind', 'system')
  ELSE json_object('kind', 'everywhere') END)`

const SavedInJsonSchema = Schema.fromJsonString(RuleSavedInSchema)

export const savedIn = Effect.fn("SqlitePermissionStore.savedIn")(function* (
  sql: SqlClient.SqlClient,
  list: RuleList
) {
  const spaceId = list.kind === PERMISSION_RULE_LIST.space ? list.spaceId : null
  const rows = yield* sql<{ readonly saved_in: string }>`
    SELECT ${ruleSavedInSql(sql, { kind: sql`${list.kind}`, spaceId: sql`${spaceId}` })} AS saved_in
  `.pipe(Effect.mapError(storage("run_grants", "Could not read the Space's name")))
  return yield* Schema.decodeUnknownEffect(SavedInJsonSchema)(rows[0]?.saved_in).pipe(
    Effect.mapError(storage("run_grants", "Could not read where the rule went"))
  )
})

const error = (
  operation: PermissionStoreOperation,
  reason: PermissionStoreError["reason"],
  message: string,
  cause?: unknown
) =>
  new PermissionStoreError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const storage = (operation: PermissionStoreOperation, message: string) => (cause: unknown) =>
  cause instanceof PermissionStoreError ? cause : error(operation, "storage", message, cause)

const runRuleHome = Effect.fn("SqlitePermissionStore.runRuleHome")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql<{
    readonly authority_json: string | null
    readonly authority: RunAuthorityState
    readonly space_name: string | null
  }>`
    SELECT run.authority_json, space.name AS space_name,
      ${runAuthorityState(sql, sql`run.metadata_json`, sql`run.run_id`, sql`run.session_id`)} AS authority
    FROM chat_runs AS run
    LEFT JOIN spaces AS space ON space.space_id = json_extract(run.authority_json, '$.owns.space_id')
    WHERE run.run_id = ${runId}
  `.pipe(Effect.mapError(storage("run_grants", "Could not read the run's Space")))
  const row = rows[0]
  if (row === undefined || row.authority !== RUN_AUTHORITY_STATE.active) return undefined
  const authority = storedAuthority(row.authority_json)
  if (authority === undefined) return undefined
  return { list: ownRuleList(authority) ?? { kind: "global" }, spaceName: row.space_name ?? "" }
})

export const runRuleList = (
  sql: SqlClient.SqlClient,
  runId: string
): Effect.Effect<RuleList | undefined, PermissionStoreError, never> =>
  runRuleHome(sql, runId).pipe(Effect.map((home) => home?.list))

export const connectorUpdatedAt = Effect.fn("SqlitePermissionStore.connectorUpdatedAt")(function* (
  sql: SqlClient.SqlClient,
  serverName: string
) {
  const rows = yield* sql<{ readonly updated_at: string }>`
      SELECT updated_at FROM mcp_servers WHERE name = ${serverName} LIMIT 1
    `.pipe(Effect.mapError(storage("run_grants", "Could not validate the MCP permission source")))
  return rows[0]?.updated_at
})

export const cardRuleSubjects = (input: {
  readonly toolName: string
  readonly serverName: string | undefined
  readonly data: unknown
}): ReadonlyArray<RuleSubject> | undefined => {
  if (input.serverName !== undefined)
    return [{ kind: "tool", tool: input.toolName, server: input.serverName }]
  if (input.toolName === VAULT_USE_KEY_TOOL) {
    const key = Schema.decodeUnknownOption(VaultKeyApprovalDataSchema)(input.data)
    return Option.isSome(key)
      ? [{ kind: "vault_key", name: key.value.vault_key, keyId: key.value.vault_key_id }]
      : undefined
  }
  if (input.toolName !== COMMAND_TOOL) {
    const subject = toolGrantSubject(input.toolName, input.data)
    return subject === undefined ? undefined : [subject]
  }
  const words = Schema.decodeUnknownOption(WordsGrantApprovalDataSchema)(input.data)
  if (Option.isSome(words))
    return [{ kind: "words", text: wordsRuleText(words.value.words_grant.text) }]
  const data = Schema.decodeUnknownOption(CommandGrantApprovalDataSchema)(input.data)
  return Option.isSome(data) ? commandSubjects(data.value.command_grant.rules) : undefined
}

export const approvalPermissionContext = Effect.fn(
  "SqlitePermissionStore.approvalPermissionContext"
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string
    readonly toolName: string
    readonly source: string | undefined
    readonly data: unknown
  }
) {
  const serverName = parseMcpSource(input.source)?.serverName
  const subjects = cardRuleSubjects({ toolName: input.toolName, serverName, data: input.data })
  if (subjects === undefined) return null
  const home = yield* runRuleHome(sql, input.runId)
  if (home === undefined) return null
  const updatedAt = serverName === undefined ? null : yield* connectorUpdatedAt(sql, serverName)
  if (updatedAt === undefined) return null
  const ownOnly = subjects.every((subject) => subject.kind === PERMISSION_RULE_SUBJECT.vaultKey)
  const lists: ReadonlyArray<RuleList> =
    home.list.kind === PERMISSION_RULE_LIST.global || ownOnly
      ? [home.list]
      : [home.list, { kind: "global" }]
  const places: RuleSavedIn[] = []
  for (const list of lists) {
    const saves = yield* allowsSave(sql, { subjects, list }).pipe(
      Effect.mapError(storage("run_grants", "Could not read the rules"))
    )
    if (saves) places.push(yield* savedIn(sql, list))
  }
  if (places.length === 0) return null
  return {
    principal: principalOf(home.list),
    places,
    mcp:
      serverName === undefined || updatedAt === null
        ? null
        : { serverName, source: mcpSource(serverName), serverUpdatedAt: updatedAt }
  }
})

export const grantCardRulesInTransaction = (
  sql: SqlClient.SqlClient,
  input: {
    readonly subjects: ReadonlyArray<RuleSubject>
    readonly list: RuleList
    readonly source: RuleSource
  }
): Effect.Effect<boolean, PermissionStoreError, never> =>
  saveAllowsInTransaction(sql, input).pipe(
    Effect.mapError(storage("run_grants", "Could not store the permission rule"))
  )

export const makePermissionStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): PermissionStore["Service"] => {
  const sql = writer.sql
  const offerHolders = Effect.fn("SqlitePermissionStore.offerHolders")(function* (runId: string) {
    const home = yield* runRuleHome(sql, runId)
    if (home === undefined) return null
    return {
      shared:
        home.list.kind === PERMISSION_RULE_LIST.space
          ? { kind: "space" as const, principal: principalOf(home.list), name: home.spaceName }
          : null
    }
  })

  const allowSaves = Effect.fn("SqlitePermissionStore.allowSaves")(
    function* (change: PermissionChange, serverName: string | null, list: RuleList) {
      return yield* allowsSave(sql, { subjects: allowSubjects(change, serverName) ?? [], list })
    },
    Effect.mapError(storage("offers", "Could not read the rules"))
  )

  const offerHistory = Effect.fn("SqlitePermissionStore.offerHistory")(function* (
    runId: string,
    change: PermissionChange
  ) {
    const toolName =
      change.kind === PERMISSION_CHANGE.tool || change.kind === PERMISSION_CHANGE.site
        ? change.tool
        : null
    const origin = change.kind === PERMISSION_CHANGE.site ? change.origin : null
    const rows = yield* sql<{
      readonly approvals: number
      readonly offer: OfferHistory["offer"] | null
    }>`
      SELECT
        (SELECT COUNT(*) FROM pending_approvals AS approval
          WHERE approval.session_id = run.session_id AND approval.tool_name = ${toolName}
            AND (${origin} IS NULL
              OR (json_extract(approval.payload_json, '$.approval_data.origin') = ${origin}
                AND json_extract(approval.payload_json, '$.approval_data.reviewer') IS NOT 'user'))
            AND approval.delivery_mode = 'pause' AND approval.kind = 'tool_approval'
            AND approval.status = 'approved') AS approvals,
        (SELECT CASE
            WHEN json_extract(question.permission_offer_json, '$.decision') = 'no' THEN 'declined'
            WHEN json_extract(question.permission_offer_json, '$.decision') IS NOT NULL THEN 'saved'
            WHEN question.closed_at IS NOT NULL THEN 'none'
            ELSE 'open' END
          FROM run_questions AS question
          WHERE question.permission_offer_json IS NOT NULL
            AND json_extract(question.permission_offer_json, '$.session_id') = run.session_id
            AND json_extract(question.permission_offer_json, '$.change') = ${changeJson(change)}
          ORDER BY question.created_at DESC LIMIT 1) AS offer
      FROM chat_runs AS run WHERE run.run_id = ${runId}
    `.pipe(Effect.mapError(storage("offers", "Could not read the chat's approvals")))
    return { approvals: rows[0]?.approvals ?? 0, offer: rows[0]?.offer ?? "none" }
  })

  return PermissionStore.of({ offerHolders, allowSaves, offerHistory })
}
