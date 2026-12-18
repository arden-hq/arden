import { ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import {
  collapseBlockContent,
  CONTEXT_VM_SOURCE,
  isContextVmMode,
  blockText,
  estimatePinTokens,
  MAX_COLLAPSE_SUMMARY_CHARS,
  pinIdOf,
  rebuildView,
  selectBlocks,
  untrackedPinBlocks,
  type ContextCollapse,
  type ContextPin,
  type ContextTombstone,
  type ContextVmMode,
  type ContextVmOps,
  type ContextVmRebuild,
  type ContextVmState
} from "../context-vm/model.js"
import {
  ContextVmStore,
  ContextVmStoreError,
  type ContextVmChange,
  type ContextVmOperation
} from "../context-vm/store.js"
import {
  messageAuthor,
  StoredMessageEnvelopeSchema,
  type StoredMessageEnvelope
} from "../transcript/model.js"
import type { PersistenceDeps } from "./deps.js"
import { decodeJson, encodeJson } from "./json.js"
import { ActiveContextError, loadActiveContext, replaceActiveContext } from "./session-rows.js"
import { appendSessionTurn } from "./turns.js"

interface VmRow {
  readonly mode: string | null
  readonly flush_requested: number
}

interface PinRow {
  readonly pin_id: string
  readonly ref: string
  readonly offset_chars: number
  readonly limit_chars: number
  readonly label: string | null
  readonly content: string
  readonly approx_tokens: number
  readonly pinned_at_generation: number
}

interface TombstoneRow {
  readonly block_id: string
  readonly created_at_generation: number
}

interface CollapseRow {
  readonly collapse_id: string
  readonly block_ids_json: string
  readonly summary: string
  readonly created_at_generation: number
}

const BlockIds = Schema.Array(Schema.String)

const failure = (
  operation: ContextVmOperation,
  reason: ContextVmStoreError["reason"],
  message: string,
  sessionId: string,
  cause?: unknown
) =>
  new ContextVmStoreError({
    operation,
    reason,
    message,
    sessionId,
    ...(cause === undefined ? {} : { cause })
  })

const preserve =
  (operation: ContextVmOperation, sessionId: string, message: string) =>
  (cause: unknown): ContextVmStoreError =>
    cause instanceof ContextVmStoreError
      ? cause
      : failure(operation, "storage", message, sessionId, cause)

export const makeContextVmStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): ContextVmStore["Service"] => {
  const sql = writer.sql

  const generationOf = Effect.fn("SqliteContextVm.generation")(function* (
    client: SqlClient.SqlClient,
    operation: ContextVmOperation,
    sessionId: string
  ) {
    const rows = yield* client<{ readonly context_generation: number }>`
      SELECT context_generation FROM sessions
      WHERE session_id = ${sessionId} AND archived_at IS NULL LIMIT 1`
    const row = rows[0]
    if (row === undefined)
      return yield* failure(operation, "not_found", "Active Session was not found", sessionId)
    return row.context_generation
  })

  const activeMessages = (
    client: SqlClient.SqlClient,
    operation: ContextVmOperation,
    sessionId: string
  ) =>
    loadActiveContext(client, sessionId).pipe(
      Effect.mapError((cause) =>
        cause instanceof ActiveContextError
          ? failure(
              operation,
              cause.reason === "corrupt" ? "corrupt" : "invalid",
              cause.message,
              sessionId,
              cause
            )
          : failure(operation, "storage", "Could not load the active context", sessionId, cause)
      )
    )

  const loadPins = Effect.fn("SqliteContextVm.pins")(function* (
    client: SqlClient.SqlClient,
    sessionId: string
  ) {
    const rows = yield* client<PinRow>`
      SELECT pin_id, ref, offset_chars, limit_chars, label, content, approx_tokens, pinned_at_generation
      FROM session_context_pins WHERE session_id = ${sessionId}
      ORDER BY created_at ASC, pin_id ASC`
    return rows.map((row): ContextPin => ({
      pinId: row.pin_id,
      ref: row.ref,
      offset: row.offset_chars,
      limit: row.limit_chars,
      label: row.label ?? undefined,
      content: row.content,
      approxTokens: row.approx_tokens,
      pinnedAtGeneration: row.pinned_at_generation
    }))
  })

  const loadVm = Effect.fn("SqliteContextVm.vm")(function* (
    client: SqlClient.SqlClient,
    operation: ContextVmOperation,
    sessionId: string
  ) {
    const row = (yield* client<VmRow>`
      SELECT mode, flush_requested FROM session_context_vm WHERE session_id = ${sessionId}`)[0]
    if (row === undefined) return { mode: undefined, flushRequested: false }
    if (row.mode !== null && !isContextVmMode(row.mode))
      return yield* failure(operation, "corrupt", "Context VM mode is corrupt", sessionId)
    return { mode: row.mode ?? undefined, flushRequested: row.flush_requested === 1 }
  })

  const insertTombstones = Effect.fn("SqliteContextVm.tombstones")(function* (
    sessionId: string,
    generation: number,
    blockIds: ReadonlyArray<string>
  ) {
    const now = DateTime.formatIso(yield* DateTime.now)
    for (const blockId of blockIds)
      yield* sql`INSERT OR IGNORE INTO session_context_tombstones
        (session_id, block_id, created_at_generation, created_at)
        VALUES (${sessionId}, ${blockId}, ${generation}, ${now})`
  })

  const loadState = Effect.fn("SqliteContextVm.loadState")(function* (
    operation: ContextVmOperation,
    sessionId: string,
    defaultMode: ContextVmMode
  ) {
    const generation = yield* generationOf(writer.reader, operation, sessionId)
    const vm = yield* loadVm(writer.reader, operation, sessionId)
    const pins = yield* loadPins(writer.reader, sessionId)
    const ops = yield* loadContextVmOps(writer.reader, operation, sessionId)
    return {
      mode: vm.mode ?? defaultMode,
      flushRequested: vm.flushRequested,
      generation,
      pins,
      ...ops
    } satisfies ContextVmState
  })

  const state: ContextVmStore["Service"]["state"] = ({ sessionId, defaultMode }) =>
    writer
      .snapshot(loadState("state", sessionId, defaultMode))
      .pipe(Effect.mapError(preserve("state", sessionId, "Could not read the Context VM")))

  const view: ContextVmStore["Service"]["view"] = ({ sessionId, defaultMode }) =>
    writer
      .snapshot(
        Effect.gen(function* () {
          const loaded = yield* loadState("view", sessionId, defaultMode)
          const messages = yield* activeMessages(writer.reader, "view", sessionId)
          return { state: loaded, messages }
        })
      )
      .pipe(Effect.mapError(preserve("view", sessionId, "Could not read the Context VM")))

  const pin: ContextVmStore["Service"]["pin"] = Effect.fn("SqliteContextVm.pin")(function* (input) {
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const generation = yield* generationOf(sql, "pin", input.sessionId)
          const pins = yield* loadPins(sql, input.sessionId)
          const existing = pins.find(
            (candidate) =>
              candidate.ref === input.pin.ref &&
              candidate.offset === input.pin.offset &&
              candidate.limit === input.pin.limit
          )
          const active = yield* activeMessages(sql, "pin", input.sessionId)
          const live = new Set(pins.map((pin) => pin.pinId))
          const retiredTokens = active.reduce((total, message) => {
            const pinId = pinIdOf(message)
            return pinId === undefined || live.has(pinId)
              ? total
              : total + estimatePinTokens(blockText(message.content))
          }, 0)
          const usedTokens = pins.reduce(
            (total, candidate) => total + candidate.approxTokens,
            retiredTokens
          )
          if (existing !== undefined)
            return {
              kind: "pinned" as const,
              pin: existing,
              usedTokens,
              budgetTokens: input.budgetTokens
            }
          if (usedTokens + input.pin.approxTokens > input.budgetTokens)
            return {
              kind: "over_budget" as const,
              requestedTokens: input.pin.approxTokens,
              usedTokens,
              budgetTokens: input.budgetTokens
            }
          const now = DateTime.formatIso(yield* DateTime.now)
          yield* sql`INSERT INTO session_context_pins (
                session_id, pin_id, ref, offset_chars, limit_chars, label, content, approx_tokens,
                pinned_at_generation, created_at
              ) VALUES (
                ${input.sessionId}, ${input.pin.pinId}, ${input.pin.ref}, ${input.pin.offset},
                ${input.pin.limit}, ${input.pin.label ?? null}, ${input.pin.content},
                ${input.pin.approxTokens}, ${generation}, ${now}
              )`
          return {
            kind: "pinned" as const,
            pin: { ...input.pin, pinnedAtGeneration: generation },
            usedTokens: usedTokens + input.pin.approxTokens,
            budgetTokens: input.budgetTokens
          }
        })
      )
      .pipe(Effect.mapError(preserve("pin", input.sessionId, "Could not pin the saved output")))
  })

  const unpin: ContextVmStore["Service"]["unpin"] = Effect.fn("SqliteContextVm.unpin")(function* ({
    sessionId,
    target
  }) {
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const generation = yield* generationOf(sql, "unpin", sessionId)
          const pins = yield* loadPins(sql, sessionId)
          const messages = yield* activeMessages(sql, "unpin", sessionId)
          const change = unpinTarget(pins, messages, target)
          if (change.kind === "refused") return change
          if (change.pinIds.length === 0 && change.blockIds.length > 0) {
            const { collapses } = yield* loadContextVmOps(sql, "unpin", sessionId)
            const collapsing = new Set(collapses.flatMap(({ blockIds }) => blockIds))
            const overlap = change.blockIds.find((id) => collapsing.has(id))
            if (overlap !== undefined)
              return {
                kind: "refused" as const,
                reason: `${overlap} is already part of a pending collapse`
              }
          }
          if (change.pinIds.length > 0)
            yield* sql`DELETE FROM session_context_pins
                WHERE session_id = ${sessionId} AND pin_id IN ${sql.in(change.pinIds)}`
          yield* insertTombstones(sessionId, generation, change.blockIds)
          return change
        })
      )
      .pipe(Effect.mapError(preserve("unpin", sessionId, "Could not unpin the context")))
  })

  const collapse: ContextVmStore["Service"]["collapse"] = Effect.fn("SqliteContextVm.collapse")(
    function* (input) {
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const summary = input.summary.trim()
            if (summary.length === 0 || summary.length > MAX_COLLAPSE_SUMMARY_CHARS)
              return {
                kind: "refused" as const,
                reason: `The summary must have 1 to ${MAX_COLLAPSE_SUMMARY_CHARS} characters`
              }
            const generation = yield* generationOf(sql, "collapse", input.sessionId)
            const messages = yield* activeMessages(sql, "collapse", input.sessionId)
            const selection = selectBlocks(messages, input.blockIds, { allowPins: false })
            if (selection.kind === "refused") return selection
            const ops = yield* loadContextVmOps(sql, "collapse", input.sessionId)
            const pending = new Set(
              ops.collapses.flatMap((pendingCollapse) => pendingCollapse.blockIds)
            )
            const overlap = selection.blockIds.find((blockId) => pending.has(blockId))
            if (overlap !== undefined)
              return {
                kind: "refused" as const,
                reason: `${overlap} is already part of a pending collapse`
              }
            const blockIdsJson = yield* encodeJson(BlockIds, selection.blockIds)
            const now = DateTime.formatIso(yield* DateTime.now)
            yield* sql`INSERT INTO session_context_collapses (
                session_id, collapse_id, block_ids_json, summary, created_at_generation, created_at
              ) VALUES (
                ${input.sessionId}, ${input.collapseId}, ${blockIdsJson}, ${summary},
                ${generation}, ${now}
              )`
            return { kind: "recorded" as const, pinIds: [], blockIds: selection.blockIds }
          })
        )
        .pipe(
          Effect.mapError(preserve("collapse", input.sessionId, "Could not record the collapse"))
        )
    }
  )

  const requestFlush: ContextVmStore["Service"]["requestFlush"] = (sessionId) =>
    writer
      .transact(
        Effect.gen(function* () {
          yield* generationOf(sql, "flush", sessionId)
          const now = DateTime.formatIso(yield* DateTime.now)
          yield* sql`INSERT INTO session_context_vm (session_id, mode, flush_requested, updated_at)
            VALUES (${sessionId}, NULL, 1, ${now})
            ON CONFLICT (session_id) DO UPDATE SET flush_requested = 1, updated_at = excluded.updated_at`
        })
      )
      .pipe(Effect.mapError(preserve("flush", sessionId, "Could not request a context rebuild")))

  const setMode: ContextVmStore["Service"]["setMode"] = ({ sessionId, mode }) =>
    writer
      .transact(
        Effect.gen(function* () {
          yield* generationOf(sql, "mode", sessionId)
          const now = DateTime.formatIso(yield* DateTime.now)
          yield* sql`INSERT INTO session_context_vm (session_id, mode, flush_requested, updated_at)
            VALUES (${sessionId}, ${mode}, 0, ${now})
            ON CONFLICT (session_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`
        })
      )
      .pipe(Effect.mapError(preserve("mode", sessionId, "Could not set the Context VM mode")))

  const materialize: ContextVmStore["Service"]["materialize"] = Effect.fn(
    "SqliteContextVm.materialize"
  )(function* (input) {
    const sessionId = input.sessionId
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const generation = yield* generationOf(sql, "materialize", sessionId)
          if (generation !== input.expectedGeneration)
            return yield* failure(
              "materialize",
              "conflict",
              "Session context changed before the Context VM rebuild",
              sessionId
            )
          const messages = yield* activeMessages(sql, "materialize", sessionId)
          if (
            messages.length !== input.expectedIds.length ||
            messages.some((message, index) => message.message_id !== input.expectedIds[index])
          )
            return yield* failure(
              "materialize",
              "conflict",
              "The run has messages the active context does not have yet",
              sessionId
            )
          const ops = yield* loadContextVmProjectionOps(sql, sessionId, generation, messages)
          const projection = projectContextVm({
            messages,
            ops,
            turnId: input.turnId,
            createdAt: DateTime.formatIso(yield* DateTime.now)
          })
          yield* writeContextVmProjection(sql, sessionId, projection, input.turnId)
          if (projection.messages === messages) return { kind: "unchanged" as const }
          const next = projection.messages
          yield* replaceActiveContext(sql, sessionId, next)
          const updated = yield* sql<{ readonly context_generation: number }>`
            UPDATE sessions
            SET context_generation = context_generation + 1,
                metadata = json_remove(COALESCE(metadata, '{}'), '$.last_input_tokens')
            WHERE session_id = ${sessionId} AND archived_at IS NULL
              AND context_generation = ${input.expectedGeneration}
            RETURNING context_generation`
          const contextGeneration = updated[0]?.context_generation
          if (contextGeneration === undefined)
            return yield* failure(
              "materialize",
              "conflict",
              "Session context changed while the Context VM rebuilt",
              sessionId
            )
          return {
            kind: "rebuilt" as const,
            contextGeneration,
            messages: next,
            tombstoned: projection.rebuild.tombstoned,
            collapsed: projection.rebuild.collapsed.map((range) => range.collapse.collapseId)
          }
        })
      )
      .pipe(
        Effect.mapError(preserve("materialize", sessionId, "Could not rebuild the active context"))
      )
  })

  return ContextVmStore.of({
    state,
    view,
    pin,
    unpin,
    collapse,
    requestFlush,
    setMode,
    materialize
  })
}

const loadContextVmOps = Effect.fn("SqliteContextVm.ops")(function* (
  client: SqlClient.SqlClient,
  operation: ContextVmOperation,
  sessionId: string
) {
  const tombstoneRows = yield* client<TombstoneRow>`
    SELECT block_id, created_at_generation FROM session_context_tombstones
    WHERE session_id = ${sessionId} ORDER BY created_at ASC, block_id ASC`
  const collapseRows = yield* client<CollapseRow>`
    SELECT collapse_id, block_ids_json, summary, created_at_generation
    FROM session_context_collapses WHERE session_id = ${sessionId}
    ORDER BY created_at ASC, collapse_id ASC`
  const collapses = yield* Effect.forEach(collapseRows, (row) =>
    decodeJson(BlockIds, row.block_ids_json).pipe(
      Effect.mapError((cause) =>
        failure(operation, "corrupt", "Context collapse block ids are corrupt", sessionId, cause)
      ),
      Effect.map((blockIds): ContextCollapse => ({
        collapseId: row.collapse_id,
        blockIds,
        summary: row.summary,
        createdAtGeneration: row.created_at_generation
      }))
    )
  )
  const tombstones = tombstoneRows.map((row): ContextTombstone => ({
    blockId: row.block_id,
    createdAtGeneration: row.created_at_generation
  }))
  return { tombstones, collapses } satisfies ContextVmOps
})

export const loadContextVmProjectionOps = Effect.fn("SqliteContextVm.projectionOps")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  generation: number,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  const ops = yield* loadContextVmOps(sql, "materialize", sessionId)
  if (!messages.some((message) => message.arden_context_pin_session_id === sessionId)) return ops
  const pins = yield* sql<Pick<PinRow, "pin_id">>`
    SELECT pin_id FROM session_context_pins WHERE session_id = ${sessionId}`
  const ids = untrackedPinBlocks({
    messages,
    sessionId,
    pinIds: new Set(pins.map(({ pin_id }) => pin_id)),
    tombstones: ops.tombstones
  })
  return {
    ...ops,
    tombstones: [
      ...ops.tombstones,
      ...ids.map((blockId) => ({ blockId, createdAtGeneration: generation }))
    ]
  } satisfies ContextVmOps
})

interface ContextVmProjection {
  readonly rebuild: ContextVmRebuild<StoredMessageEnvelope>
  readonly blocks: ReadonlyArray<StoredMessageEnvelope>
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
}

export const projectContextVm = ({
  messages,
  ops,
  turnId,
  createdAt
}: {
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
  readonly ops: ContextVmOps
  readonly turnId: string
  readonly createdAt: string
}): ContextVmProjection => {
  const rebuild = rebuildView(messages, ops)
  const blocks = rebuild.collapsed.map((range): StoredMessageEnvelope => ({
    message_id: `context-vm:${range.collapse.collapseId}`,
    role: ROLE.developer,
    created_at: createdAt,
    turn_id: turnId,
    content: collapseBlockContent(range),
    arden_context_source: CONTEXT_VM_SOURCE.collapse,
    arden_context_collapse_id: range.collapse.collapseId,
    ...(range.anchorId === undefined ? {} : { arden_context_vm_anchor: range.anchorId })
  }))
  const changed = rebuild.tombstoned.length > 0 || blocks.length > 0
  return { rebuild, blocks, messages: changed ? [...rebuild.kept, ...blocks] : messages }
}

export const writeContextVmProjection = Effect.fn("SqliteContextVm.writeProjection")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  projection: ContextVmProjection,
  turnId: string
) {
  const { rebuild, blocks } = projection
  yield* sql`DELETE FROM session_context_tombstones WHERE session_id = ${sessionId}
    AND block_id NOT IN (SELECT value FROM json_each(${JSON.stringify(rebuild.deferredTombstones)}))`
  yield* sql`DELETE FROM session_context_collapses WHERE session_id = ${sessionId}
    AND collapse_id NOT IN (SELECT value FROM json_each(${JSON.stringify(rebuild.deferredCollapses)}))`
  yield* sql`UPDATE session_context_vm SET flush_requested = 0 WHERE session_id = ${sessionId}`
  yield* writeContextVmAnchors(sql, sessionId, rebuild.reanchored)
  if (blocks.length === 0) return
  const sequences = yield* sql<{ readonly value: number }>`
    SELECT COALESCE(MAX(seq) + 1, 0) AS value FROM session_messages WHERE session_id = ${sessionId}`
  const firstSequence = sequences[0]?.value ?? 0
  for (const [index, block] of blocks.entries()) {
    const messageJson = yield* encodeJson(StoredMessageEnvelopeSchema, block)
    yield* sql`INSERT INTO session_messages (
      session_id, message_id, seq, role, message_json, client_id, created_at, search_text, author
    ) VALUES (
      ${sessionId}, ${block.message_id}, ${firstSequence + index}, ${block.role},
      ${messageJson}, NULL, ${block.created_at}, NULL, ${messageAuthor(block)}
    )`
  }
  yield* appendSessionTurn(sql, { sessionId, turnId, firstSequence, messages: blocks })
})

export const writeContextVmAnchors = Effect.fn("SqliteContextVm.writeAnchors")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  for (const message of messages) {
    const messageJson = yield* encodeJson(StoredMessageEnvelopeSchema, message)
    yield* sql`UPDATE session_messages SET message_json = ${messageJson}
      WHERE session_id = ${sessionId} AND message_id = ${message.message_id}`
  }
})

export const clearContextVm = Effect.fn("SqliteContextVm.clear")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  yield* sql`DELETE FROM session_context_pins WHERE session_id = ${sessionId}`
  yield* sql`DELETE FROM session_context_tombstones WHERE session_id = ${sessionId}`
  yield* sql`DELETE FROM session_context_collapses WHERE session_id = ${sessionId}`
  yield* sql`DELETE FROM session_context_vm WHERE session_id = ${sessionId}`
})

const unpinTarget = (
  pins: ReadonlyArray<ContextPin>,
  messages: ReadonlyArray<StoredMessageEnvelope>,
  target: string
): ContextVmChange => {
  const block = messages.find((message) => message.message_id === target)
  const blockPin = block === undefined ? undefined : pinIdOf(block)
  const byPin = pins.filter(
    (candidate) => candidate.pinId === target || candidate.pinId === blockPin
  )
  const chosen = byPin.length > 0 ? byPin : pins.filter((candidate) => candidate.ref === target)
  if (chosen.length > 0 || blockPin !== undefined) {
    const pinIds = new Set([
      ...chosen.map((candidate) => candidate.pinId),
      ...(blockPin === undefined ? [] : [blockPin])
    ])
    return {
      kind: "recorded",
      pinIds: [...pinIds].filter((pinId) => pins.some((candidate) => candidate.pinId === pinId)),
      blockIds: messages.flatMap((message) => {
        const pinId = pinIdOf(message)
        return pinId !== undefined && pinIds.has(pinId) ? [message.message_id] : []
      })
    }
  }
  if (block === undefined)
    return {
      kind: "refused",
      reason: `${target} is not a pin, a pinned ref, or a block in the active context`
    }
  const selection = selectBlocks(messages, [target], { allowPins: false })
  return selection.kind === "refused"
    ? selection
    : { kind: "recorded", pinIds: [], blockIds: selection.blockIds }
}
