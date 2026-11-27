import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { CHANGE_ENTRY_OUTCOME } from "@arden-hq/protocol/chat"
import { Clock, Effect, Predicate, Schema } from "effect"
import { DEFAULT_APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { UpdateAutomationInputSchema } from "@arden-hq/protocol/effect/automations"
import { parseJsonText } from "@arden-hq/protocol/common"
import { sameJson } from "@arden-hq/std/json"
import { sha256Hex } from "@arden-hq/std/hash"
import {
  type Automation,
  AUTOMATION_CHAT_CHOICE,
  AUTOMATION_CONTEXT_MODE,
  AUTOMATION_HISTORY,
  type AutomationChatChoice,
  type AutomationContextMode,
  type AutomationHistory
} from "@arden-hq/protocol/automations"

import type { AutomationCatalog, PromptWriter } from "../automations/catalog.js"
import type { AutomationRules, PersonalAutomationTriggers } from "../automations/model.js"
import type { MutationOperationIdentity } from "../tools/mutation-receipt.js"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { AUTOMATION_WRITE_TOOL, type AutomationWriteTool } from "../automations/tool-names.js"
import {
  AutomationTriggersSchema,
  dropMeasuredRows,
  makeTriggerArming,
  refuseSystemRunOnlyIf,
  rematchHeldEvents,
  sameTriggers,
  scheduleEffect,
  writtenTriggers
} from "./automation-trigger-arming.js"
import {
  automationIdEffect,
  type AutomationRow,
  type AutomationStoreDeps,
  openRunSince,
  storeError,
  strict,
  systemSpecOf
} from "./automation-rows.js"
import { automationPatch } from "../automations/automation-patch.js"
import { captureMutationVersions } from "./mutation-links.js"
import { chatsFollowJobName } from "./space-row.js"
import { decodeJson, encodeJson } from "./json.js"
import { haltAutomation } from "./automation-authority.js"
import {
  hasRunOnlyIf,
  lockedSystemChanges,
  lockedSystemMessage,
  systemTakesTrigger
} from "../automations/system-settings.js"
import { insertSession } from "./session-rows.js"
import {
  isSpaceWorkJob,
  isUserAutomationPurpose,
  JOB_PURPOSE,
  type JobPurpose
} from "../job-classification.js"
import { iso } from "../../runtime/clock.js"
import { makeAutomationRowReads } from "./automation-row-reads.js"
import { namedPublicRef } from "../public-ref.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { resumeAutomation } from "./automation-auto-pause.js"
import { specSchedule } from "./system-automations.js"
import { triggerRecord, type TriggerRecord } from "../automations/trigger-record.js"
import { type AutomationJobLeaseRef, AutomationStoreError } from "../automations/store.js"
import { userAutomationSql } from "./authority-sql.js"

export interface AutomationWriteSource {
  readonly runId: string
  readonly toolCallId: string
}

export interface InstructionRow {
  readonly name: string
  readonly description: string | null
  readonly prompt: string
  readonly model: string | null
  readonly context_mode: string
  readonly triggers: string
  readonly thread_id: string | null
  readonly cooldown_minutes: number | null
  readonly prompt_author: string | null
  readonly instruction_revision_id: number | null
}

type StoredInstruction = Pick<
  InstructionRow,
  "prompt" | "model" | "context_mode" | "triggers" | "thread_id" | "cooldown_minutes"
>

interface InstructionSnapshot extends Omit<StoredInstruction, "triggers"> {
  readonly triggers: ReadonlyArray<TriggerRecord>
}

type InstructionDestination =
  | { readonly kind: typeof AUTOMATION_CHAT_CHOICE.own }
  | { readonly kind: typeof AUTOMATION_CHAT_CHOICE.yours; readonly publicRef: string }

export const instructionDestination = Effect.fn("Automation.instructionDestination")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
  sessionId: string | null
) {
  if (sessionId === null) return undefined
  const [row] = yield* sql<{
    readonly origin_automation_id: string | null
    readonly public_ref: string | null
  }>`SELECT origin_automation_id, public_ref FROM sessions
      WHERE session_id = ${sessionId} LIMIT 1`
  if (row === undefined) return undefined
  if (row.origin_automation_id === automationId) return { kind: AUTOMATION_CHAT_CHOICE.own }
  if (row.origin_automation_id !== null || row.public_ref === null) return undefined
  return { kind: AUTOMATION_CHAT_CHOICE.yours, publicRef: row.public_ref }
})

export const instructionSnapshot = (row: StoredInstruction): InstructionSnapshot => ({
  prompt: row.prompt,
  model: row.model,
  context_mode: row.context_mode,
  triggers: Schema.decodeUnknownSync(AutomationTriggersSchema)(parseJsonText(row.triggers)).map(
    triggerRecord
  ),
  thread_id: row.thread_id,
  cooldown_minutes: row.cooldown_minutes
})

export const instructionHash = (payload: string): string => sha256Hex(payload)

const field = (object: unknown, key: string): unknown =>
  Predicate.isObject(object) ? object[key] : undefined

export const matchesInstructionReceipt = (input: {
  readonly result: unknown
  readonly args: unknown
  readonly toolName: string
  readonly automationRef: string | undefined
  readonly instruction: InstructionSnapshot
  readonly destination: InstructionDestination | undefined
}): boolean => {
  const data = field(input.result, "data")
  const host = field(input.result, "host")
  const receipt = field(host, "mutation_receipt")
  if (
    input.automationRef === undefined ||
    field(input.result, "is_error") === true ||
    field(receipt, "outcome") !== CHANGE_ENTRY_OUTCOME.applied ||
    field(data, "automation_ref") !== input.automationRef ||
    field(data, "prompt") !== input.instruction.prompt ||
    field(data, "model") !== input.instruction.model ||
    field(data, "cooldown_minutes") !== input.instruction.cooldown_minutes ||
    field(data, "history") !==
      (input.instruction.context_mode === AUTOMATION_CONTEXT_MODE.fresh
        ? AUTOMATION_HISTORY.fresh
        : AUTOMATION_HISTORY.chat) ||
    !sameJson(field(data, "triggers"), input.instruction.triggers)
  )
    return false
  if (input.destination === undefined) return false
  if (input.destination.kind === AUTOMATION_CHAT_CHOICE.own) {
    if (field(data, "chat") !== AUTOMATION_CHAT_CHOICE.own || field(data, "chat_ref") != null)
      return false
  } else if (
    field(data, "chat") !== AUTOMATION_CHAT_CHOICE.yours ||
    field(data, "chat_ref") !== input.destination.publicRef
  )
    return false
  if (input.toolName === AUTOMATION_WRITE_TOOL.update)
    return field(input.args, "automation_ref") === input.automationRef
  return (
    input.toolName === AUTOMATION_WRITE_TOOL.create &&
    field(input.args, "prompt") === input.instruction.prompt
  )
}

export const prepareInstructionRevision = Effect.fn("Automation.prepareInstructionRevision")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly automationId: string
      readonly instruction: StoredInstruction
      readonly previousRevisionId: number | null
      readonly promptAuthor: string | null
      readonly source: AutomationWriteSource | undefined
      readonly toolName: AutomationWriteTool
      readonly writtenAt: string
    }
  ) {
    const payload = JSON.stringify(instructionSnapshot(input.instruction))
    const hash = instructionHash(payload)
    if (input.previousRevisionId !== null) {
      const [previous] = yield* sql<{ readonly instruction_hash: string }>`
        SELECT instruction_hash FROM automation_instruction_revisions
        WHERE revision_id = ${input.previousRevisionId} AND task_id = ${input.automationId}`
      if (previous === undefined) throw new Error("Automation instruction revision is missing")
      if (previous.instruction_hash === hash) return input.previousRevisionId
    }
    if (input.source !== undefined) {
      const [call] = yield* sql<{ readonly tool_call_id: string }>`
        SELECT tool_call_id FROM tool_calls
        WHERE run_id = ${input.source.runId}
          AND tool_call_id = ${input.source.toolCallId}
          AND tool_name = ${input.toolName} AND status = 'running' LIMIT 1`
      if (call === undefined) throw new Error("Automation write source is not a running tool call")
    }
    const [created] = yield* sql<{ readonly revision_id: number }>`
      INSERT INTO automation_instruction_revisions (
        task_id, instruction_json, instruction_hash,
        prompt_author, source_run_id, source_tool_call_id, written_at
      ) VALUES (
        ${input.automationId}, ${payload}, ${hash},
        ${input.promptAuthor}, ${input.source?.runId ?? null}, ${input.source?.toolCallId ?? null},
        ${input.writtenAt}
      ) RETURNING revision_id`
    if (created === undefined) throw new Error("Automation instruction revision was not saved")
    return created.revision_id
  }
)

export const insertOwnChat = <A, E, R>(input: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: AutomationStoreDeps["sessionEvents"]
  readonly automationId: string
  readonly sessionId: string
  readonly name: string
  readonly model: string | null
  readonly approvalMode: string
  readonly startedAt: string
  readonly complete: Effect.Effect<A, E, R>
}): Effect.Effect<A, SessionLifecycleEventError | SqlError | E, UnitOfWork | R> =>
  insertSession({
    sql: input.sql,
    session: {
      type: "channel",
      sessionId: input.sessionId,
      publicRef: namedPublicRef(input.name, input.sessionId),
      startedAt: input.startedAt,
      name: input.name,
      metadata: JSON.stringify({
        approval_mode: input.approvalMode,
        policy_generation: 0
      }),
      spaceId: null,
      chatModel: input.model,
      originAutomationId: input.automationId
    },
    lifecycle: { kind: "announce", events: input.sessionEvents, complete: input.complete }
  })

const ownChat = Effect.fn("SqliteAutomationStore.ownChat")(function* (input: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: AutomationStoreDeps["sessionEvents"]
  readonly automationId: string
  readonly name: string
  readonly model: string | null
  readonly mutation?: MutationOperationIdentity | undefined
}) {
  const own = yield* input.sql<{ readonly session_id: string }>`
    SELECT session_id FROM sessions
    WHERE origin_automation_id = ${input.automationId}
      AND session_type = 'channel'
      AND archived_at IS NULL
    ORDER BY started_at DESC
    LIMIT 1
  `
  if (own[0] !== undefined) return own[0].session_id
  const sessionId = yield* nextId
  const recordVersions = yield* captureMutationVersions(input.sql, {
    domain: "session",
    id: sessionId,
    identity: input.mutation
  })
  yield* insertOwnChat({
    ...input,
    sessionId,
    approvalMode: DEFAULT_APPROVAL_MODE,
    startedAt: iso(yield* Clock.currentTimeMillis),
    complete: Effect.void
  })
  yield* recordVersions
  return sessionId
})

export const makeOwnChats = ({
  writer,
  sessionEvents
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents">): {
  prepareOwnChat: (
    lease: AutomationJobLeaseRef
  ) => Effect.Effect<string, AutomationStoreError, never>
} => {
  const sql = writer.sql
  const prepareOwnChat = Effect.fn("SqliteAutomationStore.prepareOwnChat")(function* (
    lease: AutomationJobLeaseRef
  ) {
    const automationId = lease.payload.automationId
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly name: string; readonly model: string | null }>`
            SELECT name, model FROM scheduled_tasks
            WHERE task_id = ${automationId} AND ${userAutomationSql()}`
          const row = rows[0]
          if (row === undefined) {
            return yield* storeError(
              "prepare_run_session",
              "not_found",
              "Only a user's Automation has its own chat",
              automationId
            )
          }
          return yield* ownChat({ sql, sessionEvents, automationId, ...row })
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "prepare_run_session",
                "storage",
                "Could not prepare the Automation's own chat",
                automationId,
                cause
              )
        )
      )
  })
  return { prepareOwnChat }
}

export const requireUserChat = Effect.fn("SqliteAutomationStore.requireUserChat")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: "create" | "update",
  automationId?: string
) {
  const rows = yield* sql<{
    readonly session_type: string
    readonly origin_automation_id: string | null
    readonly origin_purpose: JobPurpose | null
  }>`
    SELECT session.session_type, session.origin_automation_id, origin.purpose AS origin_purpose
    FROM sessions AS session LEFT JOIN scheduled_tasks AS origin
      ON origin.task_id = session.origin_automation_id
    WHERE session.session_id = ${sessionId} AND session.archived_at IS NULL
    LIMIT 1
  `
  const chat = rows[0]
  const yours =
    (chat?.session_type === SESSION_TYPE.chat && chat.origin_automation_id === null) ||
    (chat?.session_type === SESSION_TYPE.channel &&
      chat.origin_purpose !== null &&
      isSpaceWorkJob({ purpose: chat.origin_purpose }))
  if (!yours) {
    return yield* storeError(
      operation,
      "invalid",
      "An Automation's chat must be one of your active chats or a Space room",
      automationId
    )
  }
})

export const historyContextMode = (history: AutomationHistory): "fresh" | "continue" =>
  history === AUTOMATION_HISTORY.chat
    ? AUTOMATION_CONTEXT_MODE.continue
    : AUTOMATION_CONTEXT_MODE.fresh

const contextHistory = (contextMode: AutomationContextMode): AutomationHistory =>
  contextMode === AUTOMATION_CONTEXT_MODE.continue
    ? AUTOMATION_HISTORY.chat
    : AUTOMATION_HISTORY.fresh

export const setupModel = (input: {
  readonly chat: AutomationChatChoice["kind"]
  readonly history: AutomationHistory
  readonly requested: string | null | undefined
  readonly stored: string | null
  readonly operation: "create" | "update"
  readonly automationId?: string
}): Effect.Effect<string | null, AutomationStoreError> => {
  if (input.chat === AUTOMATION_CHAT_CHOICE.yours && input.history === AUTOMATION_HISTORY.chat) {
    return input.requested == null
      ? Effect.succeed(null)
      : Effect.fail(
          storeError(
            input.operation,
            "invalid",
            "An Automation that reads one of your chats runs on that chat's model",
            input.automationId
          )
        )
  }
  return Effect.succeed(input.requested === undefined ? input.stored : input.requested)
}

const updatedNextRunAt = (input: {
  readonly rules: AutomationRules["Service"]
  readonly enabled: boolean
  readonly rescheduled: boolean
  readonly schedule: Pick<PersonalAutomationTriggers, "times">
  readonly storedNextRunAt: string | null
  readonly nowMs: number
}): string | null => {
  if (!input.enabled) return null
  if (!input.rescheduled) {
    if (input.storedNextRunAt === null) return null
    const carried = Date.parse(input.storedNextRunAt)
    return Number.isFinite(carried) ? iso(carried) : null
  }
  const next = input.rules.nextRunAt(input.schedule, input.nowMs)
  if (next === null || !Number.isFinite(next)) return null
  return iso(next)
}

export type UpdateAutomation = (
  automationId: string,
  input: Parameters<AutomationCatalog["Service"]["update"]>[1],
  promptWriter: PromptWriter,
  source?: AutomationWriteSource
) => Effect.Effect<Automation | null, AutomationStoreError>

export const makeAutomationUpdate = ({
  writer,
  sessionEvents,
  rules,
  chosenThread
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules"> & {
  readonly chosenThread: ReturnType<typeof makeChosenThread>
}): UpdateAutomation => {
  const sql = writer.sql
  const { findAutomationRow, get } = makeAutomationRowReads({ writer, rules })
  const { rearmAutomation } = makeTriggerArming({ writer, sessionEvents })
  const update = Effect.fn("SqliteAutomationStore.update")(function* (
    automationId: string,
    input,
    promptWriter: PromptWriter,
    source?: AutomationWriteSource
  ) {
    const validAutomationId = yield* automationIdEffect(automationId, "update")
    const valid = yield* Schema.decodeUnknownEffect(UpdateAutomationInputSchema)(
      input,
      strict
    ).pipe(
      Effect.map(({ changes }) => automationPatch(changes)),
      Effect.mapError((cause) =>
        storeError("update", "invalid", "Invalid Automation update", validAutomationId, cause)
      )
    )
    const updatedAutomationId = yield* writer
      .transact(
        Effect.gen(function* () {
          const recordVersions = yield* captureMutationVersions(sql, {
            domain: "automation",
            id: validAutomationId,
            identity: source
          })
          const ownedChats = yield* sql<{
            readonly session_id: string
          }>`SELECT session_id FROM sessions WHERE origin_automation_id = ${validAutomationId}`
          const recordChats = yield* Effect.forEach(ownedChats, (chat) =>
            captureMutationVersions(sql, {
              domain: "session",
              id: chat.session_id,
              identity: source
            })
          )
          const row = yield* findAutomationRow(validAutomationId, "update")
          if (row === null) return null
          const spec =
            row.purpose === JOB_PURPOSE.system ? yield* systemSpecOf(rules, row, "update") : null
          if (spec !== null) {
            const locked = lockedSystemChanges(row, valid, spec)
            if (locked.length > 0) {
              return yield* storeError(
                "update",
                "invalid",
                lockedSystemMessage(locked, spec),
                validAutomationId
              )
            }
          }
          const threadId =
            valid.chat === undefined
              ? row.thread_id
              : yield* chosenThread(valid.chat, row, validAutomationId, source)
          const threadChanged = threadId !== row.thread_id
          if (threadChanged) {
            if (
              (yield* sql`
                SELECT 1 WHERE ${openRunSince(sql, sql`${validAutomationId}`)} IS NOT NULL
              `).length > 0
            ) {
              return yield* storeError(
                "update",
                "conflict",
                "Wait for the current Automation run before changing its chat",
                validAutomationId
              )
            }
          }
          const history = valid.history ?? (spec === null ? contextHistory(row.context_mode) : null)
          const systemModel = valid.model === undefined ? row.model : valid.model
          const chatKind =
            valid.chat?.kind ??
            (row.thread_origin_automation_id === validAutomationId ? "own" : "yours")
          const model =
            history === null
              ? systemModel
              : yield* setupModel({
                  chat: chatKind,
                  history,
                  requested: valid.model,
                  stored: row.model,
                  operation: "update",
                  automationId: validAutomationId
                })
          if (chatKind === AUTOMATION_CHAT_CHOICE.yours && history === AUTOMATION_HISTORY.fresh) {
            yield* ownChat({
              sql,
              sessionEvents,
              automationId: validAutomationId,
              name: valid.name ?? row.name,
              model,
              mutation: source
            })
          }
          const currentTriggers = yield* decodeJson(AutomationTriggersSchema, row.triggers).pipe(
            Effect.mapError((cause) =>
              storeError(
                "update",
                "corrupt",
                "Stored Automation triggers are corrupt",
                validAutomationId,
                cause
              )
            )
          )
          const stored = { triggers: currentTriggers, lastId: row.trigger_last_id }
          const written =
            valid.triggers === undefined
              ? stored
              : yield* writtenTriggers(stored, valid.triggers, "update", validAutomationId)
          const schedule = yield* scheduleEffect(
            rules,
            written.triggers,
            "update",
            validAutomationId
          )
          if (spec !== null && !spec.triggers.some(hasRunOnlyIf))
            yield* refuseSystemRunOnlyIf(schedule.triggers, validAutomationId)
          if (
            spec !== null &&
            !schedule.triggers.every((trigger) => systemTakesTrigger(spec, trigger))
          )
            return yield* storeError(
              "update",
              "invalid",
              "This system Automation takes only triggers for new mail, GitHub items and calendar changes",
              validAutomationId
            )
          const triggersJson =
            valid.triggers === undefined
              ? row.triggers
              : yield* encodeJson(AutomationTriggersSchema, schedule.triggers).pipe(
                  Effect.mapError((cause) =>
                    storeError(
                      "update",
                      "storage",
                      "Could not encode Automation triggers",
                      validAutomationId,
                      cause
                    )
                  )
                )
          let triggersSource = row.triggers_source
          if (valid.triggers !== undefined) {
            const pickedDefault =
              spec !== null &&
              sameTriggers(
                schedule.triggers,
                (yield* specSchedule(rules, spec, "update")).schedule.triggers
              )
            triggersSource = pickedDefault ? null : "manual"
          }
          const enabled = valid.enabled ?? row.enabled === 1
          if (enabled && row.enabled === 0 && threadId !== null) {
            const archivedSpace = yield* sql`
              SELECT 1 FROM sessions AS chat JOIN spaces AS space ON space.space_id = chat.space_id
              WHERE chat.session_id = ${threadId} AND space.archived_at IS NOT NULL LIMIT 1`
            if (archivedSpace.length > 0) {
              return yield* storeError(
                "update",
                "conflict",
                "Its chat's Space is archived. Restore the Space to resume it",
                validAutomationId
              )
            }
          }
          const rescheduled =
            valid.triggers !== undefined || (valid.enabled === true && row.enabled === 0)
          const nextRunAt = updatedNextRunAt({
            rules,
            enabled,
            rescheduled,
            schedule,
            storedNextRunAt: row.next_run_at,
            nowMs: yield* Clock.currentTimeMillis
          })
          const name = valid.name ?? row.name
          const promptRewritten = valid.prompt !== undefined && valid.prompt !== row.prompt
          let promptAuthor = promptRewritten ? promptWriter : row.prompt_author
          if (spec !== null && valid.prompt === spec.prompt) promptAuthor = null
          const cooldownMinutes =
            valid.cooldown_minutes === undefined ? row.cooldown_minutes : valid.cooldown_minutes
          const instructionRevisionId =
            isUserAutomationPurpose(row.purpose) && row.builtin === 0
              ? yield* prepareInstructionRevision(sql, {
                  automationId: validAutomationId,
                  instruction: {
                    prompt: valid.prompt ?? row.prompt,
                    model,
                    context_mode: history === null ? row.context_mode : historyContextMode(history),
                    triggers: triggersJson,
                    thread_id: threadId,
                    cooldown_minutes: cooldownMinutes
                  },
                  previousRevisionId: row.instruction_revision_id,
                  promptAuthor,
                  source,
                  toolName: AUTOMATION_WRITE_TOOL.update,
                  writtenAt: iso(yield* Clock.currentTimeMillis)
                })
              : row.instruction_revision_id
          yield* chatsFollowJobName(sql, validAutomationId, name)
          yield* sql`
          UPDATE scheduled_tasks
          SET followup_generation = followup_generation + 1, name = ${name},
              description = ${valid.description ?? row.description},
              description_source = ${valid.description === undefined ? row.description_source : "manual"},
              prompt = ${valid.prompt ?? row.prompt},
              prompt_author = ${promptAuthor},
              model = ${model},
              context_mode = ${history === null ? row.context_mode : historyContextMode(history)},
              triggers = ${triggersJson},
              trigger_last_id = ${written.lastId},
              next_run_at = ${row.enabled === 1 ? nextRunAt : null},
              cooldown_minutes = ${cooldownMinutes},
              thread_id = ${threadId},
              triggers_source = ${triggersSource},
              instruction_revision_id = ${instructionRevisionId}
          WHERE task_id = ${validAutomationId}
        `
          if (enabled && row.enabled === 0)
            yield* resumeAutomation({ sql, automationId: validAutomationId, nextRunAt })
          else if (valid.enabled === false && row.enabled === 0)
            yield* sql`UPDATE scheduled_tasks SET auto_resume_at = NULL
              WHERE task_id = ${validAutomationId}`
          else if (!enabled && row.enabled === 1)
            yield* haltAutomation({
              sql,
              sessionEvents,
              automationId: validAutomationId,
              halt: "pause"
            })
          if (valid.triggers !== undefined) {
            const previous = yield* scheduleEffect(
              rules,
              currentTriggers,
              "update",
              validAutomationId
            )
            if (enabled && row.enabled === 1) yield* dropMeasuredRows(sql, validAutomationId)
            yield* rematchHeldEvents({
              sql,
              rules,
              automationId: validAutomationId,
              triggers: schedule.triggers,
              purpose: row.purpose
            })
            if (schedule.count === null || previous.count?.every_n !== schedule.count.every_n) {
              yield* sql`DELETE FROM automation_count_state WHERE task_id = ${validAutomationId}`
            }
            if (enabled && schedule.idle !== null) {
              yield* rearmAutomation(
                {
                  automationId: validAutomationId,
                  idle: schedule.idle.idle_minutes,
                  count: null,
                  chatQuiet: null
                },
                yield* Clock.currentTimeMillis
              )
            }
          }
          const currentChats = yield* sql<{
            readonly session_id: string
          }>`SELECT session_id FROM sessions WHERE origin_automation_id = ${validAutomationId}`
          const recordNewChats = yield* Effect.forEach(
            currentChats.filter(
              (chat) => !ownedChats.some((old) => old.session_id === chat.session_id)
            ),
            (chat) =>
              captureMutationVersions(sql, {
                domain: "session",
                id: chat.session_id,
                identity: source
              })
          )
          yield* sql`
            UPDATE sessions
            SET chat_model = ${model}
            WHERE origin_automation_id = ${validAutomationId}
              AND session_type = 'channel'
              AND archived_at IS NULL
          `
          yield* recordVersions
          yield* Effect.all([...recordChats, ...recordNewChats])
          return validAutomationId
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "update",
                "storage",
                "Could not update Automation",
                validAutomationId,
                cause
              )
        )
      )
    if (updatedAutomationId === null) return null
    return yield* get(updatedAutomationId)
  })
  return update
}

type ChosenThread = (
  chat: AutomationChatChoice,
  row: AutomationRow,
  automationId: string,
  mutation: AutomationWriteSource | undefined
) => Effect.Effect<string, AutomationStoreError | SqlError | SessionLifecycleEventError, UnitOfWork>

export const makeChosenThread = ({
  sql,
  sessionEvents
}: {
  readonly sql: PersistenceDeps["writer"]["sql"]
  readonly sessionEvents: AutomationStoreDeps["sessionEvents"]
}): ChosenThread => {
  const chosenThread = Effect.fn("SqliteAutomationStore.chosenThread")(function* (
    chat: AutomationChatChoice,
    row: AutomationRow,
    automationId: string,
    mutation: AutomationWriteSource | undefined
  ) {
    if (chat.kind === AUTOMATION_CHAT_CHOICE.yours) {
      yield* requireUserChat(sql, chat.session_id, "update", automationId)
      return chat.session_id
    }
    if (row.thread_origin_automation_id === automationId && row.thread_id !== null) {
      return row.thread_id
    }
    return yield* ownChat({
      sql,
      sessionEvents,
      automationId,
      name: row.name,
      model: row.model,
      mutation
    })
  })
  return chosenThread
}
