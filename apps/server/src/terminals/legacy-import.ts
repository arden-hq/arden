import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { parseJsonText } from "@arden-hq/protocol/common"
import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import { Effect, Schema } from "effect"
import { readFile, unlink } from "node:fs/promises"
import { join } from "node:path"
import {
  TERMINAL_NOTICE_OUTCOME,
  type LegacyTerminalRow,
  type TerminalNoticeStore
} from "../persistence/terminals/store.js"

const commandFields = {
  sessionId: Schema.NonEmptyString,
  toolCallId: Schema.NonEmptyString,
  id: Schema.Int,
  command: Schema.NonEmptyString,
  approvalMode: ApprovalModeSchema
}
const Running = Schema.Struct({
  ...commandFields,
  pid: Schema.optionalKey(Schema.Int),
  startedAt: Schema.Finite
})
const Pending = Schema.Struct({
  ...commandFields,
  clientId: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
  outcome: Schema.Literals(Object.values(TERMINAL_NOTICE_OUTCOME))
})
const Manifest = Schema.Union([
  Schema.Array(Running),
  Schema.Struct({ running: Schema.Array(Running), pending: Schema.Array(Pending) })
])
const decodeManifest = Schema.decodeUnknownEffect(Manifest)

export const importLegacyTerminalNotices = Effect.fn("TerminalNotices.importLegacy")(function* (
  dir: string,
  notices: TerminalNoticeStore["Service"],
  now: number
) {
  const file = join(dir, "terminals.json")
  const raw = yield* Effect.tryPromise(() => readFile(file, "utf8")).pipe(
    Effect.catch((error) =>
      isErrnoCode(error.cause, ERRNO.ENOENT) ? Effect.succeed(undefined) : Effect.fail(error)
    )
  )
  if (raw === undefined) return
  const decoded = yield* decodeManifest(parseJsonText(raw))
  const manifest = "running" in decoded ? decoded : { running: decoded, pending: [] }
  const running = manifest.running.filter(
    (command) =>
      !manifest.pending.some(
        (notice) =>
          notice.sessionId === command.sessionId &&
          notice.toolCallId === command.toolCallId &&
          notice.id === command.id
      )
  )
  const rows = [
    ...manifest.pending.map(
      (notice, index) =>
        ({
          kind: "pending",
          notice: {
            ...notice,
            terminalId: index + 1,
            startedAt: now,
            pid: undefined,
            processStart: undefined,
            attempt: 0
          }
        }) as const
    ),
    ...running.map(
      (command, index) =>
        ({
          kind: "running",
          command: {
            ...command,
            terminalId: manifest.pending.length + index + 1,
            clientId: `terminal-restart:${command.toolCallId}`,
            pid: command.pid,
            processStart: undefined
          }
        }) as const
    )
  ] satisfies ReadonlyArray<LegacyTerminalRow>
  yield* notices.importLegacy(rows, now)
  yield* Effect.tryPromise(() => unlink(file))
})
