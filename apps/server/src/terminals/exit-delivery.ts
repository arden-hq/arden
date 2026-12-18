import { onWindows, signalProcessGroup } from "@arden-hq/std/process"
import { formatDurationFine } from "@arden-hq/std/time"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { execFileSync } from "node:child_process"
import { Cause, Clock, Effect, Exit, Layer, Queue, Schedule } from "effect"

import { ChatMessage } from "../chat/message.js"
import { isPermanentChatDeliveryFailure } from "../chat/message-errors.js"
import type { ChatSendInput } from "../chat/message-input.js"
import {
  TERMINAL_NOTICE_OUTCOME,
  TerminalNoticeStore,
  type DetachedCommand,
  type ProcessExited,
  type TerminalNotice
} from "../persistence/terminals/store.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"
import { DataRoot } from "../runtime/data-root.js"
import { serializeOperationalCause } from "../runtime/operational-events.js"
import { outboxRetryDelayMs } from "../runtime/outbox.js"
import { PROCESS_EXIT, type ProcessExit } from "./live-process.js"
import { importLegacyTerminalNotices } from "./legacy-import.js"
import { TerminalSessions } from "./service.js"
import {
  TERMINAL_EVENT,
  TERMINAL_PHASE,
  makeTerminalStore,
  type ExitNotice,
  type TerminalInfo,
  type TerminalStore
} from "./store.js"

const EXIT_NOTICE_DELAY_MS = 1_500

type TerminalChange =
  | { readonly kind: "read"; readonly command: DetachedCommand }
  | {
      readonly kind: "exited"
      readonly command: DetachedCommand
      readonly exit: ProcessExited
      readonly content: string | undefined
    }

const cancelled = {
  outcome: TERMINAL_NOTICE_OUTCOME.cancelled,
  exitCode: undefined,
  signal: undefined
} satisfies ProcessExited

export const terminalSessionsWithExitRecording: Layer.Layer<
  TerminalSessions,
  never,
  TerminalNoticeStore | DataRoot
> = Layer.effect(
  TerminalSessions,
  Effect.gen(function* () {
    const notices = yield* TerminalNoticeStore
    const root = yield* DataRoot
    const bootAt = yield* Clock.currentTimeMillis
    yield* importLegacyTerminalNotices(root.dir, notices, bootAt).pipe(Effect.orDie)
    const lastId = yield* notices.lastTerminalId().pipe(Effect.orDie)
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>())
    const interrupted = yield* notices.running().pipe(Effect.orDie)
    for (const command of interrupted) {
      yield* Effect.sync(() => stopOrphan(command))
      yield* notices
        .exited({
          command,
          exit: cancelled,
          notice: { content: restartText(command), dueAtMs: bootAt }
        })
        .pipe(Effect.orDie)
    }
    const terminals = makeTerminalStore({
      lastId: Math.max(lastId, bootAt),
      beforeDetach: (terminal) =>
        runPromise(
          notices.track({
            ...detachedCommand(terminal),
            processStart: processStart(terminal.pid)
          })
        )
    })
    const changes = yield* Queue.unbounded<TerminalChange>()
    const unsubscribe = terminals.subscribe((event) => {
      const terminal = event.terminal
      if (event.type === TERMINAL_EVENT.output || terminal.phase !== TERMINAL_PHASE.detached) return
      const command = detachedCommand(terminal)
      switch (event.type) {
        case TERMINAL_EVENT.readExit:
          Queue.offerUnsafe(changes, { kind: "read", command })
          return
        case TERMINAL_EVENT.state:
          if (terminal.exit === undefined) return
          Queue.offerUnsafe(changes, {
            kind: "exited",
            command,
            exit: processExited(terminal.exit),
            content: unreadText(terminals, terminal)
          })
          return
        case TERMINAL_EVENT.removed:
          if (terminal.exit !== undefined) return
          Queue.offerUnsafe(changes, {
            kind: "exited",
            command,
            exit: cancelled,
            content: event.notify
              ? `Arden stopped the command you left running: \`${command.command}\` (session ${terminal.id}).`
              : undefined
          })
      }
    })
    const record = Effect.fn("TerminalNotices.record")(
      function* (change: TerminalChange) {
        if (change.kind === "read") return yield* notices.settle(change.command)
        const now = yield* Clock.currentTimeMillis
        yield* notices.exited({
          command: change.command,
          exit: change.exit,
          notice:
            change.content === undefined
              ? undefined
              : { content: change.content, dueAtMs: now + EXIT_NOTICE_DELAY_MS }
        })
      },
      Effect.retry({ times: 2, schedule: Schedule.spaced(100) }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not record a detached command", { cause })
      )
    )
    const close = Effect.gen(function* () {
      const stopping = yield* Effect.sync(() => {
        unsubscribe()
        return terminals.dispose()
      })
      yield* Queue.clear(changes).pipe(
        Effect.flatMap((remaining) => Effect.forEach(remaining, record, { discard: true })),
        Effect.ensuring(Effect.promise(() => stopping))
      )
    })
    yield* Effect.addFinalizer(() => close)
    yield* Effect.uninterruptibleMask((restore) =>
      restore(Queue.take(changes)).pipe(Effect.flatMap(record))
    ).pipe(Effect.forever, Effect.forkScoped)
    return terminals
  })
)

export const TerminalExitDeliveryRuntime: Layer.Layer<
  never,
  never,
  TerminalSessions | TerminalNoticeStore | ChatMessage
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const terminals = yield* TerminalSessions
    const notices = yield* TerminalNoticeStore
    const chat = yield* ChatMessage
    const scheduler = yield* DeliveryScheduler
    yield* scheduler.registerTask(
      DELIVERY_OUTBOX.terminalNotices,
      DELIVERY_OUTBOX.terminalNotices,
      terminalNoticePass(terminals, notices, chat)
    )
  })
)

const terminalNoticePass = Effect.fn("TerminalNotices.pass")(function* (
  terminals: TerminalStore,
  notices: TerminalNoticeStore["Service"],
  chat: Pick<ChatMessage["Service"], "send">
) {
  const now = yield* Clock.currentTimeMillis
  const { due, nextDueAt } = yield* notices.due(now)
  let retryAt: number | undefined
  for (const notice of due) {
    const live = liveTerminal(terminals, notice)
    if (live !== undefined && terminals.peekExitNotice(live.id) === undefined) {
      yield* notices.settle(notice)
      continue
    }
    const sent = yield* Effect.exit(chat.send(noticeInput(notice)))
    if (Exit.isSuccess(sent) || isPermanentChatDeliveryFailure(Cause.squash(sent.cause))) {
      if (Exit.isFailure(sent))
        yield* Effect.logWarning("Dropped a command notice its chat cannot take", {
          sessionId: notice.sessionId,
          error: serializeOperationalCause(sent.cause) ?? "Unknown delivery failure"
        })
      yield* notices.settle(notice)
      if (live !== undefined) terminals.takeExitNotice(live.id)
      continue
    }
    const at = (yield* Clock.currentTimeMillis) + outboxRetryDelayMs(notice.attempt + 1)
    yield* Effect.logWarning("Command notice remains pending", {
      sessionId: notice.sessionId,
      error: serializeOperationalCause(sent.cause) ?? "Unknown delivery failure"
    })
    yield* notices.defer(notice, at)
    retryAt = retryAt === undefined ? at : Math.min(retryAt, at)
  }
  if (nextDueAt === undefined) return retryAt
  return retryAt === undefined ? nextDueAt : Math.min(nextDueAt, retryAt)
})

const detachedCommand = (terminal: TerminalInfo): DetachedCommand => ({
  sessionId: terminal.sessionId,
  clientId: `terminal-exit:${terminal.runId}:${terminal.toolCallId}`,
  toolCallId: terminal.toolCallId,
  terminalId: terminal.id,
  pid: terminal.pid,
  processStart: undefined,
  command: terminal.command,
  approvalMode: terminal.approvalMode,
  startedAt: terminal.startedAt
})

const processExited = (exit: ProcessExit): ProcessExited =>
  exit.kind === PROCESS_EXIT.code
    ? {
        outcome:
          exit.code === 0 ? TERMINAL_NOTICE_OUTCOME.completed : TERMINAL_NOTICE_OUTCOME.failed,
        exitCode: exit.code,
        signal: undefined
      }
    : { outcome: TERMINAL_NOTICE_OUTCOME.failed, exitCode: undefined, signal: exit.signal }

const liveTerminal = (
  terminals: TerminalStore,
  notice: TerminalNotice
): TerminalInfo | undefined => {
  const terminal = terminals.get(notice.terminalId)
  return terminal?.sessionId === notice.sessionId && terminal.toolCallId === notice.toolCallId
    ? terminal
    : undefined
}

const unreadText = (terminals: TerminalStore, terminal: TerminalInfo): string | undefined => {
  const unread = terminals.peekExitNotice(terminal.id)
  return unread === undefined ? undefined : exitText(unread)
}

const exitText = ({ terminal, tail }: ExitNotice): string =>
  [
    `The command you left running ${exitPhrase(terminal.exit)} after ${formatDurationFine((terminal.endedAt ?? terminal.startedAt) - terminal.startedAt)}: \`${terminal.command}\` (session ${terminal.id}).`,
    tail.trim().length === 0 ? "It printed nothing new." : `Last output:\n${tail}`
  ].join("\n")

const exitPhrase = (exit: ProcessExit | undefined): string => {
  if (exit === undefined) return "ended"
  return exit.kind === PROCESS_EXIT.code
    ? `exited with code ${exit.code}`
    : `was stopped (${exit.signal})`
}

const restartText = (command: DetachedCommand): string =>
  `Arden restarted while the command was detached: \`${command.command}\` (session ${command.terminalId}). Its session ID no longer works. Check the command's effects before deciding whether to run it again.`

const noticeInput = (notice: TerminalNotice): ChatSendInput => ({
  sessionId: notice.sessionId,
  clientId: notice.clientId,
  approvalMode: notice.approvalMode,
  message: notice.content,
  sender: {
    kind: INTERACTION_KIND.completion,
    from: {
      source: INTERACTION_SOURCE.tool,
      id: `exec_command:${notice.terminalId}`,
      name: notice.command
    },
    outcome: notice.outcome,
    caused_by: { type: "tool_call", id: notice.toolCallId }
  }
})

const processStatus = (pid: number, fields: string): string | undefined => {
  try {
    return execFileSync("/bin/ps", ["-ww", "-o", fields, "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 500
    }).trim()
  } catch {
    return undefined
  }
}

const processStart = (pid: number | undefined): string | undefined => {
  if (pid === undefined || onWindows) return undefined
  const status = processStatus(pid, "pgid=,lstart=")
  const [group, ...started] = status?.split(/\s+/u) ?? []
  return group === String(pid) && started.length > 0 ? started.join(" ") : undefined
}

const stopOrphan = (command: DetachedCommand): void => {
  const pid = command.pid
  if (pid === undefined) return
  const started = processStart(pid)
  if (started === undefined) return
  if (command.processStart !== undefined) {
    if (command.processStart === started) signalProcessGroup(pid, "SIGKILL")
    return
  }
  if (
    Math.abs(Date.parse(started) - command.startedAt) <= 2_000 &&
    processStatus(pid, "command=")?.includes(command.command.slice(0, 80))
  )
    signalProcessGroup(pid, "SIGKILL")
}
