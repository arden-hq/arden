import { mkdir } from "node:fs/promises"
import path from "node:path"
import { execBatch, makeSqliteThreadClient } from "@arden-hq/sqlite-thread"
import { Context, DateTime, Effect, Layer, Option, Schema, Scope, Semaphore } from "effect"
import { Reactivity } from "effect/unstable/reactivity"
import type { SqlClient } from "effect/unstable/sql"
import { parseJsonText } from "@arden-hq/protocol/common"
import { sha256Hex } from "@arden-hq/std/hash"
import { formatBytes } from "@arden-hq/std/count"
import { decodeOpaque, encodeOpaque } from "../lib/opaque-ref.js"
import type {
  ResearchCheck,
  ResearchClaim,
  ResearchClaimStatus,
  ResearchEvidence,
  ResearchSourceSnapshot
} from "./model.js"
import {
  canonicalResearchText,
  type ResearchMutationReceipt,
  type ResearchReviewPage,
  type ResearchVerifierItem
} from "./workspace-model.js"
import { ResearchWorkspaceError } from "./workspace-storage.js"

const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_SOURCE_BYTES = 50 * 1024 * 1024
const MAX_CLAIMS = 1_000
const MAX_SOURCES = 4_000
const MAX_EVIDENCE = 4_000
const MAX_CHECKS = 8_000
const MAX_OPERATIONS = 10_000

const WORKSPACE_ID = /^research-[a-f0-9]{32}$/u
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const CursorSchema = Schema.Struct({
  version: Schema.Literal(1),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})

interface StoredOperation {
  readonly operationId: string
  readonly payloadHash: string
  readonly result: Readonly<Record<string, Schema.Json>>
  readonly createdAt: string
}

interface StoredState {
  readonly revision: number
  readonly claims: ReadonlyArray<ResearchClaim>
  readonly sources: ReadonlyArray<ResearchSourceSnapshot>
  readonly evidence: ReadonlyArray<ResearchEvidence>
  readonly checks: ReadonlyArray<ResearchCheck>
  readonly operations: ReadonlyArray<StoredOperation>
}

const emptyState = (): StoredState => ({
  revision: 0,
  claims: [],
  sources: [],
  evidence: [],
  checks: [],
  operations: []
})

const fail = (
  reason: ResearchWorkspaceError["reason"],
  message: string,
  workspaceId?: string,
  cause?: unknown
): ResearchWorkspaceError =>
  new ResearchWorkspaceError({
    reason,
    message,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(cause === undefined ? {} : { cause })
  })

const excerptSpan = (
  text: string,
  stated: { readonly start: number; readonly end: number; readonly excerpt: string }
): { readonly start: number; readonly end: number } | undefined => {
  if (stated.excerpt.length === 0) return undefined
  if (text.slice(stated.start, stated.end) === stated.excerpt)
    return { start: stated.start, end: stated.end }
  const before = text.slice(0, stated.start + stated.excerpt.length).lastIndexOf(stated.excerpt)
  const after = text.indexOf(stated.excerpt, stated.start)
  const start =
    before === -1 || (after !== -1 && after - stated.start < stated.start - before) ? after : before
  return start === -1 ? undefined : { start, end: start + stated.excerpt.length }
}

const aggregateClaimStatus = (checks: ReadonlyArray<ResearchCheck>): ResearchClaimStatus => {
  const supports = checks.some((check) => check.verdict === "supports")
  const contradicts = checks.some((check) => check.verdict === "contradicts")
  if (supports && contradicts) return "mixed"
  if (contradicts) return "contradicted"
  if (supports) return "supported"
  return "insufficient"
}

const opposing = (a: ResearchEvidence["relation"], b: ResearchEvidence["relation"]): boolean =>
  (a === "supports" && b === "contradicts") || (a === "contradicts" && b === "supports")

interface ResearchWorkspaceShape {
  readonly captureSources: (input: {
    readonly workspaceId: string
    readonly operationId: string
    readonly locator: string
    readonly title: string
    readonly texts: ReadonlyArray<string>
    readonly publishedAt: string | null
  }) => Effect.Effect<ResearchMutationReceipt, ResearchWorkspaceError>
  readonly claimRecord: (input: {
    readonly workspaceId: string
    readonly expectedRevision: number
    readonly operationId: string
    readonly statement: string
    readonly qualifiers: ReadonlyArray<string>
    readonly asOf: string | null
  }) => Effect.Effect<ResearchMutationReceipt, ResearchWorkspaceError>
  readonly evidenceRecord: (input: {
    readonly workspaceId: string
    readonly expectedRevision: number
    readonly operationId: string
    readonly claimRef: string
    readonly relation: ResearchEvidence["relation"]
    readonly snapshotRef: string
    readonly start: number
    readonly end: number
    readonly excerpt: string
    readonly note: string | null
  }) => Effect.Effect<ResearchMutationReceipt, ResearchWorkspaceError>
  readonly verifierItems: (
    workspaceId: string,
    claimRefs: ReadonlyArray<string>
  ) => Effect.Effect<
    { readonly revision: number; readonly items: ReadonlyArray<ResearchVerifierItem> },
    ResearchWorkspaceError
  >
  readonly recordChecks: (input: {
    readonly workspaceId: string
    readonly expectedRevision: number
    readonly operationId: string
    readonly checks: ReadonlyArray<Omit<ResearchCheck, "checkRef" | "checkedAt">>
  }) => Effect.Effect<ResearchMutationReceipt, ResearchWorkspaceError>
  readonly review: (
    workspaceId: string,
    options?: {
      readonly statuses?: ReadonlyArray<ResearchClaimStatus>
      readonly cursor?: string
      readonly limit?: number
    }
  ) => Effect.Effect<ResearchReviewPage, ResearchWorkspaceError>
}

export class ResearchWorkspace extends Context.Service<ResearchWorkspace, ResearchWorkspaceShape>()(
  "@arden-hq/server/research/ResearchWorkspace"
) {
  static layer(root: string): Layer.Layer<ResearchWorkspace> {
    return Layer.effect(ResearchWorkspace, makeResearchWorkspace(root))
  }
}

const makeResearchWorkspace = Effect.fn("ResearchWorkspace.make")(function* (root: string) {
  const scope = yield* Effect.scope
  const opening = yield* Semaphore.make(1)
  let client: SqlClient.SqlClient | undefined
  let ready = false

  const openDb = opening.withPermits(1)(
    Effect.gen(function* () {
      if (client === undefined) {
        yield* Effect.tryPromise(() => mkdir(root, { recursive: true, mode: 0o700 }))
        client = yield* makeSqliteThreadClient({
          filename: path.join(root, "research.sqlite")
        }).pipe(Effect.provideService(Scope.Scope, scope), Effect.provide(Reactivity.layer))
      }
      if (ready) return client
      yield* execBatch(client, [
        `CREATE TABLE IF NOT EXISTS research_workspaces (
          workspace_id TEXT PRIMARY KEY,
          state_json TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS research_sources (
          workspace_id TEXT NOT NULL,
          raw_hash TEXT NOT NULL,
          canonical_text TEXT NOT NULL,
          PRIMARY KEY (workspace_id, raw_hash)
        )`
      ])
      ready = true
      return client
    }).pipe(Effect.uninterruptible)
  )

  const withDb = <A, E>(
    workspaceId: string,
    body: (sql: SqlClient.SqlClient) => Effect.Effect<A, E>
  ): Effect.Effect<A, ResearchWorkspaceError> =>
    WORKSPACE_ID.test(workspaceId)
      ? openDb.pipe(
          Effect.mapError((cause) =>
            fail("storage", "Research workspace storage could not be opened", workspaceId, cause)
          ),
          Effect.flatMap(body),
          Effect.mapError((cause) =>
            cause instanceof ResearchWorkspaceError
              ? cause
              : fail("storage", "Research workspace operation failed", workspaceId, cause)
          )
        )
      : Effect.fail(fail("invalid", "Research workspace reference is invalid", workspaceId))

  const loadState = Effect.fn("ResearchWorkspace.loadState")(function* (
    sql: SqlClient.SqlClient,
    workspaceId: string
  ) {
    const [row] = yield* sql<{
      readonly state_json: string
    }>`SELECT state_json FROM research_workspaces WHERE workspace_id = ${workspaceId}`
    if (row === undefined) return emptyState()
    return yield* Effect.try({
      try: () => parseJsonText(row.state_json) as StoredState,
      catch: (cause) =>
        fail("corrupt", "Research state is not valid UTF-8 JSON", workspaceId, cause)
    })
  })

  const readSourceText = Effect.fn("ResearchWorkspace.readSourceText")(function* (
    sql: SqlClient.SqlClient,
    workspaceId: string,
    snapshot: ResearchSourceSnapshot
  ) {
    const [row] = yield* sql<{
      readonly canonical_text: string
    }>`SELECT canonical_text FROM research_sources
       WHERE workspace_id = ${workspaceId} AND raw_hash = ${snapshot.rawHash}`
    if (row === undefined)
      return yield* fail("corrupt", "Research source snapshot is missing", workspaceId)
    if (sha256Hex(row.canonical_text) !== snapshot.canonicalHash)
      return yield* fail("corrupt", "Research canonical source hash does not match", workspaceId)
    return row.canonical_text
  })

  const mutate = <A extends Readonly<Record<string, Schema.Json>>, E>(input: {
    readonly workspaceId: string
    readonly expectedRevision: number | null
    readonly operationId: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly apply: (
      sql: SqlClient.SqlClient,
      state: StoredState,
      timestamp: string,
      nextRevision: number
    ) => Effect.Effect<{ readonly state: StoredState; readonly result: A }, E>
  }): Effect.Effect<ResearchMutationReceipt, ResearchWorkspaceError> =>
    withDb(input.workspaceId, (sql) =>
      Effect.gen(function* () {
        if (!UUID_V4.test(input.operationId))
          return yield* fail("invalid", "Research operation id is invalid", input.workspaceId)
        if (
          input.expectedRevision !== null &&
          (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
        ) {
          return yield* fail("invalid", "Research revision is invalid", input.workspaceId)
        }
        const now = yield* DateTime.now
        const state = yield* loadState(sql, input.workspaceId)
        const payloadHash = sha256Hex(JSON.stringify(input.payload))
        const prior = state.operations.find((op) => op.operationId === input.operationId)
        if (prior !== undefined) {
          if (prior.payloadHash !== payloadHash) {
            return yield* fail(
              "conflict",
              "The operation id was already used with a different payload",
              input.workspaceId
            )
          }
          return { revision: state.revision, changed: false, result: prior.result }
        }
        if (input.expectedRevision !== null && input.expectedRevision !== state.revision) {
          return yield* fail(
            "conflict",
            `Research state is at revision ${state.revision}; review it and retry`,
            input.workspaceId
          )
        }
        if (state.operations.length >= MAX_OPERATIONS)
          return yield* fail("quota", "Research operation history is full", input.workspaceId)
        const timestamp = DateTime.formatIso(now)
        const nextRevision = state.revision + 1
        const applied = yield* input.apply(sql, state, timestamp, nextRevision)
        const next: StoredState = {
          ...applied.state,
          revision: nextRevision,
          operations: [
            ...applied.state.operations,
            {
              operationId: input.operationId,
              payloadHash,
              result: applied.result,
              createdAt: timestamp
            }
          ]
        }
        yield* sql`INSERT INTO research_workspaces (workspace_id, state_json)
          VALUES (${input.workspaceId}, ${JSON.stringify(next)})
          ON CONFLICT(workspace_id) DO UPDATE SET state_json = excluded.state_json`
        return { revision: nextRevision, changed: true, result: applied.result }
      }).pipe(sql.withTransaction)
    )

  return ResearchWorkspace.of({
    captureSources: (input) =>
      mutate({
        workspaceId: input.workspaceId,
        expectedRevision: null,
        operationId: input.operationId,
        payload: {
          locator: input.locator,
          title: input.title,
          texts: input.texts,
          publishedAt: input.publishedAt
        },
        apply: Effect.fnUntraced(function* (sql, state, timestamp, nextRevision) {
          if (input.locator.length === 0 || input.locator.length > 8_000)
            return yield* fail("invalid", "Research source locator is invalid", input.workspaceId)
          if (input.title.length > 2_000)
            return yield* fail("invalid", "Research source title is too long", input.workspaceId)
          if (input.publishedAt !== null && input.publishedAt.length > 128)
            return yield* fail(
              "invalid",
              "Research source publication date is too long",
              input.workspaceId
            )
          if (input.texts.length === 0)
            return yield* fail("invalid", "A research read needs a source.", input.workspaceId)
          if (state.sources.length + input.texts.length > MAX_SOURCES)
            return yield* fail("quota", "Research source limit reached", input.workspaceId)
          const bytes = input.texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0)
          if (bytes > MAX_SOURCE_BYTES)
            return yield* fail(
              "quota",
              `One research read may be at most ${formatBytes(MAX_SOURCE_BYTES)}`,
              input.workspaceId
            )
          const totals = new Map(state.sources.map((s) => [s.rawHash, s.bytes]))
          const stored: Array<{ readonly rawHash: string; readonly canonical: string }> = []
          const snapshots = input.texts.map((text, index): ResearchSourceSnapshot => {
            const canonical = canonicalResearchText(text)
            const rawHash = sha256Hex(text)
            const size = Buffer.byteLength(text)
            totals.set(rawHash, size)
            stored.push({ rawHash, canonical })
            return {
              snapshotRef: `source-${state.sources.length + index + 1}`,
              locator: input.locator,
              title: input.title,
              rawHash,
              canonicalHash: sha256Hex(canonical),
              renderer: "plain-text-v1",
              retrievedAt: timestamp,
              publishedAt: input.publishedAt,
              bytes: size,
              characters: canonical.length
            }
          })
          if ([...totals.values()].reduce((a, b) => a + b, 0) > MAX_TOTAL_SOURCE_BYTES)
            return yield* fail(
              "quota",
              `Research source storage exceeds ${formatBytes(MAX_TOTAL_SOURCE_BYTES)}`,
              input.workspaceId
            )
          for (const { rawHash, canonical } of stored)
            yield* sql`INSERT OR IGNORE INTO research_sources (workspace_id, raw_hash, canonical_text)
              VALUES (${input.workspaceId}, ${rawHash}, ${canonical})`
          return {
            state: { ...state, sources: [...state.sources, ...snapshots] },
            result: { snapshot_refs: snapshots.map((s) => s.snapshotRef), revision: nextRevision }
          }
        })
      }),
    claimRecord: (input) => {
      const statement = input.statement.trim()
      const qualifiers = input.qualifiers.map((v) => v.trim()).filter((v) => v.length > 0)
      return mutate({
        ...input,
        payload: { statement, qualifiers, asOf: input.asOf },
        apply: Effect.fnUntraced(function* (_sql, state, timestamp, nextRevision) {
          if (statement.length === 0)
            return yield* fail("invalid", "Claim statement must not be empty", input.workspaceId)
          if (state.claims.length >= MAX_CLAIMS)
            return yield* fail("quota", "Research claim limit reached", input.workspaceId)
          const claimRef = `claim-${state.claims.length + 1}`
          const claim: ResearchClaim = {
            claimRef,
            statement,
            qualifiers,
            asOf: input.asOf,
            status: "open",
            createdAt: timestamp,
            updatedAt: timestamp
          }
          return {
            state: { ...state, claims: [...state.claims, claim] },
            result: { claim_ref: claimRef, revision: nextRevision }
          }
        })
      })
    },
    evidenceRecord: (input) =>
      mutate({
        ...input,
        payload: {
          claimRef: input.claimRef,
          relation: input.relation,
          snapshotRef: input.snapshotRef,
          start: input.start,
          end: input.end,
          excerpt: input.excerpt,
          note: input.note
        },
        apply: Effect.fnUntraced(function* (sql, state, timestamp, nextRevision) {
          if (!state.claims.some((c) => c.claimRef === input.claimRef))
            return yield* fail(
              "not_found",
              "Claim was not found; record it first",
              input.workspaceId
            )
          if (state.evidence.length >= MAX_EVIDENCE)
            return yield* fail("quota", "Research evidence limit reached", input.workspaceId)
          const snapshot = state.sources.find((s) => s.snapshotRef === input.snapshotRef)
          if (snapshot === undefined) {
            return yield* fail(
              "not_found",
              "Source snapshot was not found; read the source again in this research agent",
              input.workspaceId
            )
          }
          const span = excerptSpan(yield* readSourceText(sql, input.workspaceId, snapshot), input)
          if (span === undefined) {
            return yield* fail(
              "invalid",
              "The excerpt does not occur in the canonical source text; copy it exactly from the source read",
              input.workspaceId
            )
          }
          const evidenceRef = `evidence-${state.evidence.length + 1}`
          const evidence: ResearchEvidence = {
            evidenceRef,
            claimRef: input.claimRef,
            snapshotRef: input.snapshotRef,
            relation: input.relation,
            start: span.start,
            end: span.end,
            excerpt: input.excerpt,
            note: input.note,
            createdAt: timestamp
          }
          const conflicts = state.evidence
            .filter(
              (item) => item.claimRef === input.claimRef && opposing(item.relation, input.relation)
            )
            .map((item) => item.evidenceRef)
          return {
            state: { ...state, evidence: [...state.evidence, evidence] },
            result: {
              evidence_ref: evidenceRef,
              snapshot_ref: input.snapshotRef,
              conflicts,
              revision: nextRevision
            }
          }
        })
      }),
    verifierItems: (workspaceId, claimRefs) =>
      withDb(
        workspaceId,
        Effect.fnUntraced(function* (sql) {
          const state = yield* loadState(sql, workspaceId)
          const selected =
            claimRefs.length === 0
              ? state.claims
              : claimRefs.map((ref) => state.claims.find((c) => c.claimRef === ref))
          if (selected.some((c) => c === undefined))
            return yield* fail("not_found", "One or more claims were not found", workspaceId)
          const items: ResearchVerifierItem[] = []
          for (const claim of selected) {
            if (claim === undefined) continue
            const refs = new Set(
              state.evidence.filter((e) => e.claimRef === claim.claimRef).map((e) => e.snapshotRef)
            )
            for (const snapshotRef of refs) {
              const snapshot = state.sources.find((s) => s.snapshotRef === snapshotRef)
              if (snapshot === undefined)
                return yield* fail(
                  "corrupt",
                  "Evidence points to a missing source snapshot",
                  workspaceId
                )
              const sourceText = yield* readSourceText(sql, workspaceId, snapshot)
              for (const item of state.evidence.filter(
                (e) => e.claimRef === claim.claimRef && e.snapshotRef === snapshotRef
              )) {
                if (sourceText.slice(item.start, item.end) !== item.excerpt)
                  return yield* fail(
                    "corrupt",
                    "Evidence span no longer matches its source",
                    workspaceId
                  )
                items.push({
                  claim,
                  snapshot,
                  evidence: {
                    evidenceRef: item.evidenceRef,
                    start: item.start,
                    end: item.end,
                    excerpt: item.excerpt
                  }
                })
                if (items.length > 50) {
                  return yield* fail(
                    "quota",
                    "More than 50 evidence spans were selected; check fewer claims at once",
                    workspaceId
                  )
                }
              }
            }
          }
          return { revision: state.revision, items }
        })
      ),
    recordChecks: (input) =>
      mutate({
        ...input,
        payload: { checks: input.checks },
        apply: Effect.fnUntraced(function* (_sql, state, timestamp, nextRevision) {
          if (state.checks.length + input.checks.length > MAX_CHECKS)
            return yield* fail("quota", "Research check limit reached", input.workspaceId)
          const added = input.checks.map((check, index): ResearchCheck => ({
            ...check,
            checkRef: `check-${state.checks.length + index + 1}`,
            checkedAt: timestamp
          }))
          for (const check of added) {
            if (!state.claims.some((c) => c.claimRef === check.claimRef))
              return yield* fail("not_found", "Checked claim was not found", input.workspaceId)
            if (!state.sources.some((s) => s.snapshotRef === check.snapshotRef))
              return yield* fail(
                "not_found",
                "Checked source snapshot was not found",
                input.workspaceId
              )
            if (
              check.evidenceRefs.some(
                (ref) =>
                  !state.evidence.some(
                    (e) =>
                      e.evidenceRef === ref &&
                      e.claimRef === check.claimRef &&
                      e.snapshotRef === check.snapshotRef
                  )
              )
            ) {
              return yield* fail(
                "not_found",
                "Checked evidence span was not found for this claim and source",
                input.workspaceId
              )
            }
          }
          const allChecks = [...state.checks, ...added]
          const checkedRefs = new Set(added.map((c) => c.claimRef))
          const claims = state.claims.map((claim) =>
            checkedRefs.has(claim.claimRef)
              ? {
                  ...claim,
                  status: aggregateClaimStatus(
                    allChecks.filter((c) => c.claimRef === claim.claimRef)
                  ),
                  updatedAt: timestamp
                }
              : claim
          )
          return {
            state: { ...state, claims, checks: allChecks },
            result: {
              checked: added.length,
              claims: claims
                .filter((c) => checkedRefs.has(c.claimRef))
                .map((c) => ({ claim_ref: c.claimRef, status: c.status })),
              revision: nextRevision
            }
          }
        })
      }),
    review: (workspaceId, options = {}) =>
      withDb(
        workspaceId,
        Effect.fnUntraced(function* (sql) {
          const state = yield* loadState(sql, workspaceId)
          const limit = options.limit ?? 20
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
            return yield* fail(
              "invalid",
              "Research review limit must be between 1 and 100",
              workspaceId
            )
          let offset = 0
          if (options.cursor !== undefined) {
            const decoded = Option.getOrUndefined(decodeOpaque(CursorSchema, options.cursor))
            if (decoded === undefined)
              return yield* fail("invalid", "Research review cursor is invalid", workspaceId)
            offset = decoded.offset
          }
          const statuses = options.statuses === undefined ? null : new Set(options.statuses)
          const filtered = state.claims.filter((c) => statuses?.has(c.status) ?? true)
          const page = filtered.slice(offset, offset + limit)
          return {
            revision: state.revision,
            claims: page.map((claim) => ({
              ...claim,
              evidence: state.evidence.filter((e) => e.claimRef === claim.claimRef),
              checks: state.checks.filter((c) => c.claimRef === claim.claimRef)
            })),
            nextCursor:
              offset + page.length < filtered.length
                ? encodeOpaque({ version: 1, offset: offset + page.length })
                : null
          }
        })
      )
  })
})

export const researchWorkspaceId = (rootSessionId: string): string =>
  `research-${sha256Hex(rootSessionId).slice(0, 32)}`
