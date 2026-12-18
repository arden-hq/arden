import type { ChatApprovalMode } from "@arden-hq/protocol/chat"
import { Context, type Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

export const PROCESS_EXITED_TOPIC = "process.exited"
export const PROCESS_EXIT_RETENTION_MS = 86_400_000

export const TERMINAL_NOTICE_OUTCOME = {
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled"
} as const

type TerminalNoticeOutcome = (typeof TERMINAL_NOTICE_OUTCOME)[keyof typeof TERMINAL_NOTICE_OUTCOME]

export class TerminalNoticeStoreError extends Schema.TaggedError<TerminalNoticeStoreError>()(
  "TerminalNoticeStoreError",
  {
    ...storeErrorFields({
      operations: ["track", "exit", "read", "deliver"],
      reasons: ["corrupt", "storage"]
    })
  }
) {}

export interface DetachedCommand {
  readonly sessionId: string
  readonly clientId: string
  readonly toolCallId: string
  readonly terminalId: number
  readonly pid: number | undefined
  readonly processStart: string | undefined
  readonly command: string
  readonly approvalMode: ChatApprovalMode
  readonly startedAt: number
}

export interface TerminalNotice extends DetachedCommand {
  readonly outcome: TerminalNoticeOutcome
  readonly content: string
  readonly attempt: number
}

export type LegacyTerminalRow =
  | { readonly kind: "running"; readonly command: DetachedCommand }
  | { readonly kind: "pending"; readonly notice: TerminalNotice }

export interface ProcessExited {
  readonly outcome: TerminalNoticeOutcome
  readonly exitCode: number | undefined
  readonly signal: string | undefined
}

export interface DueTerminalNotices {
  readonly due: ReadonlyArray<TerminalNotice>
  readonly nextDueAt: number | undefined
}

export class TerminalNoticeStore extends Context.Service<
  TerminalNoticeStore,
  {
    readonly track: (command: DetachedCommand) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly importLegacy: (
      rows: ReadonlyArray<LegacyTerminalRow>,
      now: number
    ) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly lastTerminalId: () => Effect.Effect<number, TerminalNoticeStoreError>
    readonly running: () => Effect.Effect<ReadonlyArray<DetachedCommand>, TerminalNoticeStoreError>
    readonly exited: (input: {
      readonly command: DetachedCommand
      readonly exit: ProcessExited
      readonly notice: { readonly content: string; readonly dueAtMs: number } | undefined
    }) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly released: (input: {
      readonly command: DetachedCommand
      readonly notice: { readonly content: string; readonly dueAtMs: number }
    }) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly due: (nowMs: number) => Effect.Effect<DueTerminalNotices, TerminalNoticeStoreError>
    readonly settle: (command: DetachedCommand) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly defer: (
      notice: TerminalNotice,
      dueAtMs: number
    ) => Effect.Effect<void, TerminalNoticeStoreError>
    readonly hasPending: () => Effect.Effect<boolean, TerminalNoticeStoreError>
  }
>()("@arden-hq/server/persistence/terminals/TerminalNoticeStore") {}
