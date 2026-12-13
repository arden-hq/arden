import {
  MessageReactionsResponseSchema,
  SetMessageReactionRequestSchema,
  type MessageReactionsResponse
} from "@arden-hq/protocol/chat"
import {
  DismissInboxRequestSchema,
  InboxViewSchema,
  MarkInboxReadRequestSchema
} from "@arden-hq/protocol/effect/inbox"
import {
  AnswerBlockStatesSchema,
  SaveAnswerBlockInputSchema,
  SavedAnswerBlockSchema
} from "@arden-hq/protocol/effect/sessions/answer-blocks"
import {
  SessionTerminalsResponseSchema,
  TerminalActionResponseSchema,
  TerminalInputRequestSchema,
  TerminalInputResponseSchema,
  TerminalOutputResponseSchema
} from "@arden-hq/protocol/effect/sessions/terminals"
import {
  EffectiveSessionTodoResponseSchema,
  SetTodoOverrideRequestSchema,
  TodoLifecycleResponseSchema,
  TodoSnapshotSchema
} from "@arden-hq/protocol/effect/sessions/todos"
import {
  ScriptDetailSchema,
  ScriptOwnerQuerySchema,
  ScriptRetryRequestSchema,
  ScriptSummarySchema,
  WorkflowRefSchema
} from "@arden-hq/protocol/effect/workflows"
import {
  INBOX_ITEM_SOURCE,
  INBOX_SCOPE,
  type InboxItem,
  type InboxView
} from "@arden-hq/protocol/inbox"
import type { SavedAnswerBlock } from "@arden-hq/protocol/sessions/answer-blocks"
import { TERMINAL_STATE, type SessionTerminal } from "@arden-hq/protocol/sessions/terminals"
import { Effect, Schema } from "effect"
import { ManagedOutputs } from "../../artifacts/managed-output/managed-output.js"
import {
  MailListSchema,
  MailChangeSchema,
  MailCardSchema
} from "@arden-hq/protocol/effect/sessions/mail"
import { mailCards } from "../../chat/mail.js"
import { CallerIsTheApp } from "../middleware/local-only.js"
import { ChatMessage } from "../../chat/message.js"
import { ServerConfig } from "../../config/service.js"
import {
  AnswerBlockStore,
  type SavedAnswerBlockRecord
} from "../../persistence/answer-blocks/store.js"
import { InboxStore, type InboxEntry, type InboxState } from "../../persistence/inbox/store.js"
import { MessageReactionStore, type MessageReactions } from "../../persistence/reactions/store.js"
import { wireRunQuestion } from "../../persistence/runs/stored-question.js"
import { ScriptJournal } from "../../persistence/scripts/journal.js"
import { ScriptResults } from "../../persistence/scripts/results.js"
import {
  SCRIPT_STORE_REASON,
  ScriptStore,
  ScriptStoreError
} from "../../persistence/scripts/store.js"
import { SessionQueries } from "../../persistence/sessions/queries.js"
import { TodoStore } from "../../persistence/todos/store.js"
import { iso } from "../../runtime/clock.js"
import { PROCESS_INPUT } from "../../terminals/live-process.js"
import { TerminalSessions } from "../../terminals/service.js"
import { TERMINAL_PHASE, type TerminalInfo } from "../../terminals/store.js"
import {
  ScriptAccessError,
  readOwnedScript,
  scriptDetail,
  scriptSummary
} from "../../workflows/access.js"
import { drainScriptResults } from "../../workflows/delivery.js"
import { WorkflowHost } from "../../workflows/host.js"
import { ScriptRunner } from "../../workflows/script-runner.js"
import {
  type HttpReplyError,
  forbidden,
  internalError,
  notFound,
  serviceUnavailable,
  storeErrorToHttp,
  StoreInvalid
} from "../errors.js"
import { defineRoutes } from "../route.js"

const inboxEntryToWire = (entry: InboxEntry): InboxItem => {
  const base = {
    key: entry.key,
    group_key: entry.groupKey,
    at: entry.at,
    counted: entry.counted,
    unread: entry.unread,
    read_mark:
      entry.readAt === undefined
        ? { kind: "unmarked" as const }
        : { kind: "marked" as const, read_at: entry.readAt }
  }
  switch (entry.source) {
    case INBOX_ITEM_SOURCE.blocked_task:
      return {
        ...base,
        source: entry.source,
        space: entry.space,
        item_id: entry.itemId,
        stable_key: entry.stableKey,
        numbering: entry.numbering,
        text: entry.text,
        waiting_on: entry.waitingOn,
        ask: entry.ask,
        reason: entry.reason
      }
    case INBOX_ITEM_SOURCE.approval:
      return { ...entry.approval, ...base, source: entry.source }
    case INBOX_ITEM_SOURCE.failure:
      return {
        ...base,
        source: entry.source,
        space: entry.space,
        origin: entry.origin,
        cause: entry.cause,
        run_count: entry.runCount,
        first_at: entry.firstAt,
        last_at: entry.lastAt,
        automation_paused: entry.automationPaused
      }
    case INBOX_ITEM_SOURCE.question:
      return { ...base, source: entry.source, question: wireRunQuestion(entry.question) }
    case INBOX_ITEM_SOURCE.incident:
      return {
        ...base,
        source: entry.source,
        incident_id: entry.incidentId,
        code: entry.code,
        summary: entry.summary,
        delivery_id: entry.deliveryId,
        source_run_id: entry.sourceRunId
      }
    case INBOX_ITEM_SOURCE.plan_limit:
      return {
        ...base,
        source: entry.source,
        reached: entry.reached,
        used_percent: entry.usedPercent,
        window_seconds: entry.windowSeconds,
        resets_at: entry.resetsAt
      }
  }
}

const inboxToWire = (inbox: InboxState): InboxView => ({
  generated_at: inbox.generatedAt,
  count: inbox.count,
  unread_count: inbox.unreadCount,
  total_items: inbox.totalItems,
  truncated: inbox.truncated,
  groups: inbox.groups.map((group) => ({ ...group, items: group.items.map(inboxEntryToWire) }))
})

const blockToWire = (block: SavedAnswerBlockRecord): SavedAnswerBlock => ({
  message_id: block.messageId,
  block_index: block.blockIndex,
  state: block.state
})

const wireTerminal = (terminal: TerminalInfo, cursor: number): SessionTerminal => {
  const fields = {
    id: terminal.id,
    tool_call_id: terminal.toolCallId,
    command: terminal.command,
    cwd: terminal.cwd,
    access: terminal.access,
    tty: terminal.input === PROCESS_INPUT.pipe,
    started_at: iso(terminal.startedAt),
    cursor
  }
  return terminal.exit === undefined || terminal.endedAt === undefined
    ? { ...fields, state: TERMINAL_STATE.running }
    : {
        ...fields,
        state: TERMINAL_STATE.exited,
        exit: terminal.exit,
        ended_at: iso(terminal.endedAt)
      }
}

const scriptStoreError = (error: ScriptStoreError) =>
  error.reason === SCRIPT_STORE_REASON.unsafe_retry
    ? new StoreInvalid({ detail: error.message })
    : storeErrorToHttp({ reason: error.reason, message: error.message })

const scriptAccessError = (error: unknown) => {
  if (error instanceof ScriptStoreError) return scriptStoreError(error)
  if (error instanceof ScriptAccessError) return notFound()
  return internalError(error)
}

const sessionIdParam = { sessionId: Schema.NonEmptyString }
const reactionParams = {
  sessionId: Schema.NonEmptyString,
  messageId: Schema.NonEmptyString
}
const reactionsToWire = (value: MessageReactions): MessageReactionsResponse => ({
  session_id: value.sessionId,
  message_id: value.messageId,
  reactions: [...value.reactions],
  wake: value.wake
})
const terminalParams = {
  sessionId: Schema.NonEmptyString,
  terminalId: Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))
}
const scriptParams = { workflowRef: WorkflowRefSchema }

export const sessionItemRoutes = defineRoutes(
  Effect.gen(function* () {
    const mail = yield* mailCards
    yield* mail.recover.pipe(Effect.orDie)
    const inbox = yield* InboxStore
    const todos = yield* TodoStore
    const blocks = yield* AnswerBlockStore
    const reactions = yield* MessageReactionStore
    const reactionWakeDelayMs = (yield* ServerConfig).reactionWakeDelayMs
    const terminals = yield* TerminalSessions
    const scriptStore = yield* ScriptStore
    const journal = yield* ScriptJournal
    const results = yield* ScriptResults
    const runner = yield* ScriptRunner
    const sessions = yield* SessionQueries
    const message = yield* ChatMessage
    const workflowHost = yield* WorkflowHost
    const outputs = yield* ManagedOutputs

    const ownedTerminal = (
      sessionId: string,
      terminalId: number
    ): Effect.Effect<TerminalInfo, HttpReplyError> => {
      const terminal = terminals.get(terminalId)
      return terminal !== undefined &&
        terminal.sessionId === sessionId &&
        terminal.phase === TERMINAL_PHASE.detached
        ? Effect.succeed(terminal)
        : Effect.fail(notFound())
    }

    const drainScripts = drainScriptResults({
      results,
      limit: 100,
      send: (request) => Effect.runPromise(message.send(request)),
      outputs
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("A script result is waiting to be sent", cause)
      )
    )

    const ownedScript = (ref: string, sessionId: string) =>
      readOwnedScript({ store: scriptStore, sessions, ref, sessionId }).pipe(
        Effect.mapError(scriptAccessError)
      )

    const getScript = Effect.fn("ScriptRoutes.get")(function* (ref: string, sessionId: string) {
      const record = yield* ownedScript(ref, sessionId)
      return yield* scriptDetail(journal, record)
    })

    const retryScript = Effect.fn("ScriptRoutes.retry")(function* (
      ref: string,
      sessionId: string,
      expectedVersion: number
    ) {
      const record = yield* ownedScript(ref, sessionId)
      const run = yield* message
        .detachedRun({ sessionId: record.originSessionId, runId: record.originRunId })
        .pipe(Effect.mapError(() => serviceUnavailable()))
      const host = yield* Effect.try({
        try: () => workflowHost.forRun(run),
        catch: () => serviceUnavailable()
      })
      const retried = yield* runner
        .retry({
          ref: record.ref,
          expectedVersion,
          binding: { run, host }
        })
        .pipe(Effect.mapError(scriptStoreError))
      return scriptSummary(retried)
    })

    const cancelScript = Effect.fn("ScriptRoutes.cancel")(function* (
      ref: string,
      sessionId: string
    ) {
      const record = yield* ownedScript(ref, sessionId)
      const cancelled = yield* runner
        .cancel({
          ref: record.ref,
          cancelAgent: (input) =>
            Effect.runPromise(message.cancel({ runId: input.runId }).pipe(Effect.asVoid))
        })
        .pipe(Effect.mapError(scriptStoreError))
      yield* drainScripts
      return scriptSummary(cancelled)
    })

    return {
      inbox,
      mail,
      todos,
      blocks,
      reactions,
      reactionWakeDelayMs,
      terminals,
      ownedTerminal,
      getScript,
      retryScript,
      cancelScript
    }
  }),
  (r) => [
    r.get("/inbox", { success: InboxViewSchema }, (_req, { inbox }) =>
      inbox.view().pipe(Effect.map(inboxToWire))
    ),
    r.post(
      "/inbox/read",
      { success: InboxViewSchema, payload: MarkInboxReadRequestSchema },
      ({ payload }, { inbox }) => inbox.markRead(payload).pipe(Effect.map(inboxToWire))
    ),
    r.post(
      "/inbox/dismiss",
      { success: InboxViewSchema, payload: DismissInboxRequestSchema },
      ({ payload }, { inbox }) =>
        inbox
          .dismiss(
            payload.scope === INBOX_SCOPE.group
              ? { scope: INBOX_SCOPE.group, groupKey: payload.group_key }
              : payload
          )
          .pipe(Effect.map(inboxToWire))
    ),
    r.get(
      "/sessions/:sessionId/email-drafts",
      { success: MailListSchema, params: sessionIdParam },
      ({ params }, { mail }) => mail.list(params.sessionId)
    ),
    r.post(
      "/sessions/:sessionId/email-drafts",
      { success: MailCardSchema, params: sessionIdParam, payload: MailChangeSchema },
      ({ params, payload }, { mail }) =>
        CallerIsTheApp.pipe(
          Effect.flatMap((app) => (app ? Effect.void : forbidden())),
          Effect.andThen(mail.change(params.sessionId, payload))
        )
    ),
    r.get(
      "/sessions/:sessionId/todo",
      { success: EffectiveSessionTodoResponseSchema, params: sessionIdParam },
      ({ params }, { todos }) => todos.get(params.sessionId)
    ),
    r.post(
      "/sessions/:sessionId/todo",
      {
        success: TodoSnapshotSchema,
        params: sessionIdParam,
        payload: SetTodoOverrideRequestSchema
      },
      ({ params, payload }, { todos }) => todos.setOverride(params.sessionId, payload)
    ),
    r.delete(
      "/sessions/:sessionId/todo",
      { success: TodoLifecycleResponseSchema, params: sessionIdParam },
      ({ params }, { todos }) => todos.clear(params.sessionId)
    ),
    r.delete(
      "/sessions/:sessionId/todo/override",
      { success: TodoLifecycleResponseSchema, params: sessionIdParam },
      ({ params }, { todos }) => todos.clearOverride(params.sessionId)
    ),
    r.get(
      "/sessions/:sessionId/answer-blocks",
      { success: AnswerBlockStatesSchema, params: sessionIdParam },
      ({ params }, { blocks }) =>
        blocks
          .list(params.sessionId)
          .pipe(Effect.map((saved) => ({ blocks: saved.map(blockToWire) })))
    ),
    r.put(
      "/sessions/:sessionId/answer-blocks/:messageId/:blockIndex",
      {
        success: SavedAnswerBlockSchema,
        params: {
          sessionId: Schema.NonEmptyString,
          messageId: Schema.NonEmptyString,
          blockIndex: Schema.NumberFromString.check(
            Schema.isInt(),
            Schema.isGreaterThanOrEqualTo(0)
          )
        },
        payload: SaveAnswerBlockInputSchema
      },
      ({ params, payload }, { blocks }) =>
        blocks
          .save({
            sessionId: params.sessionId,
            messageId: params.messageId,
            blockIndex: params.blockIndex,
            state: payload.state
          })
          .pipe(Effect.map(blockToWire))
    ),
    r.put(
      "/sessions/:sessionId/messages/:messageId/reaction",
      {
        success: MessageReactionsResponseSchema,
        params: reactionParams,
        payload: SetMessageReactionRequestSchema
      },
      ({ params, payload }, { reactions, reactionWakeDelayMs }) =>
        reactions
          .setUser({
            sessionId: params.sessionId,
            messageId: params.messageId,
            emoji: payload.emoji,
            wakeDelayMs: reactionWakeDelayMs
          })
          .pipe(Effect.map(reactionsToWire))
    ),
    r.delete(
      "/sessions/:sessionId/messages/:messageId/reaction",
      {
        success: MessageReactionsResponseSchema,
        params: reactionParams
      },
      ({ params }, { reactions }) =>
        reactions
          .clearUser({
            sessionId: params.sessionId,
            messageId: params.messageId
          })
          .pipe(Effect.map(reactionsToWire))
    ),
    r.get(
      "/sessions/:sessionId/terminals",
      { success: SessionTerminalsResponseSchema, params: sessionIdParam },
      ({ params }, { terminals }) =>
        Effect.sync(() => ({
          terminals: terminals
            .list(params.sessionId)
            .filter((terminal) => terminal.phase === TERMINAL_PHASE.detached)
            .map((terminal) => wireTerminal(terminal, terminals.replay(terminal.id)?.cursor ?? 0))
        }))
    ),
    r.get(
      "/sessions/:sessionId/terminals/:terminalId/output",
      {
        success: TerminalOutputResponseSchema,
        params: terminalParams,
        query: {
          after: Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
        }
      },
      ({ params, query }, { terminals, ownedTerminal }) =>
        ownedTerminal(params.sessionId, params.terminalId).pipe(
          Effect.flatMap((terminal) => {
            const replay = terminals.replay(terminal.id)
            if (replay === undefined) return Effect.fail(notFound())
            const available = replay.cursor - replay.output.length
            const start = Math.min(Math.max(query.after, available), replay.cursor)
            return Effect.succeed({
              output: replay.output.slice(start - available),
              start,
              cursor: replay.cursor
            })
          })
        )
    ),
    r.post(
      "/sessions/:sessionId/terminals/:terminalId/input",
      {
        success: TerminalInputResponseSchema,
        params: terminalParams,
        payload: TerminalInputRequestSchema
      },
      ({ params, payload }, { terminals, ownedTerminal }) =>
        ownedTerminal(params.sessionId, params.terminalId).pipe(
          Effect.map((terminal) => ({ status: terminals.write(terminal.id, payload.chars) }))
        )
    ),
    r.post(
      "/sessions/:sessionId/terminals/:terminalId/stop",
      { success: TerminalActionResponseSchema, params: terminalParams },
      ({ params }, { terminals, ownedTerminal }) =>
        ownedTerminal(params.sessionId, params.terminalId).pipe(
          Effect.map((terminal) => {
            terminals.kill(terminal.id, { notify: false })
            return { ok: true as const }
          })
        )
    ),
    r.delete(
      "/sessions/:sessionId/terminals/:terminalId",
      { success: TerminalActionResponseSchema, params: terminalParams },
      ({ params }, { terminals }) =>
        Effect.sync(() => {
          const terminal = terminals.get(params.terminalId)
          if (
            terminal?.sessionId === params.sessionId &&
            terminal.phase === TERMINAL_PHASE.detached
          ) {
            terminals.kill(terminal.id, { notify: false })
            terminals.remove(terminal.id)
          }
          return { ok: true as const }
        })
    ),
    r.get(
      "/scripts/:workflowRef",
      { success: ScriptDetailSchema, params: scriptParams, query: ScriptOwnerQuerySchema },
      ({ params, query }, { getScript }) => getScript(params.workflowRef, query.session_id)
    ),
    r.post(
      "/scripts/:workflowRef/retry",
      {
        success: ScriptSummarySchema,
        params: scriptParams,
        query: ScriptOwnerQuerySchema,
        payload: ScriptRetryRequestSchema,
        status: 202
      },
      ({ params, payload, query }, { retryScript }) =>
        retryScript(params.workflowRef, query.session_id, payload.expected_version)
    ),
    r.post(
      "/scripts/:workflowRef/cancel",
      { success: ScriptSummarySchema, params: scriptParams, query: ScriptOwnerQuerySchema },
      ({ params, query }, { cancelScript }) => cancelScript(params.workflowRef, query.session_id)
    )
  ]
)
