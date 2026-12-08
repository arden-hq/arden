import {
  APPLE_APP_MODE,
  DEFAULT_APPLE_APP_MODES,
  type AppleAppModes
} from "@arden-hq/protocol/apple-apps"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { PLATFORM } from "@arden-hq/std/process"
import { clipLine } from "@arden-hq/std/text"
import { after, type Timer } from "@arden-hq/std/timer"
import { Effect, Option, Schema, Scope } from "effect"
import { execFile } from "node:child_process"
import { watch } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { FetchedConnectionItem } from "../../persistence/connections/store.js"
import {
  redactText,
  SignalFetchError,
  standardItemTriggerEvent,
  type AppleMessageSinceRow,
  type AppleMessagesReader,
  type AppleMessagesSinceResult,
  type SignalSourceAdapter
} from "../adapter.js"

const IMESSAGE_ACCOUNT = "local"
const REQUEST_TIMEOUT_MS = 5_000
const WATCH_DEBOUNCE_MS = 350
const DEFAULT_LIMIT = 50

const AppleMessageSinceRowSchema = Schema.Struct({
  rowid: Schema.Int,
  guid: Schema.optionalKey(Schema.String),
  chat_ref: Schema.optionalKey(Schema.NullOr(Schema.String)),
  chat_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  is_group: Schema.Boolean,
  sender: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sender_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  text: Schema.String,
  timestamp: Schema.optionalKey(Schema.NullOr(Schema.String)),
  attachments_count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  is_reaction: Schema.Boolean
})

const AppleMessagesSinceResultSchema = Schema.Struct({
  head_rowid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  more: Schema.Boolean,
  messages: Schema.Array(AppleMessageSinceRowSchema)
})

const HelperErrorSchema = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.String,
    message: Schema.optionalKey(Schema.String)
  })
)

const parseHelperError = (stderr: string, cause: unknown): SignalFetchError => {
  const trimmed = stderr.trim()
  const decoded =
    trimmed.length === 0
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(HelperErrorSchema)(trimmed))
  if (decoded?.error === "full_disk_access_required") {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.imessage,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage:
        decoded.message ??
        "Full Disk Access is required to read Apple Messages. Enable it in System Settings > Privacy & Security > Full Disk Access.",
      cause
    })
  }
  if (decoded?.error === "disabled") {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.imessage,
      kind: SIGNAL_ERROR_KIND.unavailable,
      publicMessage: decoded.message ?? "Apple Messages is turned off in Settings.",
      cause
    })
  }
  if (cause instanceof Error && cause.name === "AbortError") {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.imessage,
      kind: SIGNAL_ERROR_KIND.timeout,
      publicMessage: "Apple Messages reader timed out",
      cause
    })
  }
  return new SignalFetchError({
    source: SIGNAL_SOURCE.imessage,
    kind: SIGNAL_ERROR_KIND.unavailable,
    publicMessage: decoded?.message ?? "Apple Messages could not be read",
    cause
  })
}

const runHelper = (
  helperPath: string,
  args: ReadonlyArray<string>
): Effect.Effect<AppleMessagesSinceResult, SignalFetchError> =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((resolve, reject) => {
        const composed = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        execFile(
          helperPath,
          [...args],
          { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, signal: composed },
          (error, stdout, stderr) => {
            if (error !== null) {
              reject(parseHelperError(stderr, error))
              return
            }
            resolve(stdout)
          }
        )
      }),
    catch: (cause) =>
      cause instanceof SignalFetchError
        ? cause
        : new SignalFetchError({
            source: SIGNAL_SOURCE.imessage,
            kind: SIGNAL_ERROR_KIND.unavailable,
            publicMessage: "Apple Messages helper failed",
            cause
          })
  }).pipe(
    Effect.flatMap((stdout) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(AppleMessagesSinceResultSchema))(
        stdout
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SignalFetchError({
              source: SIGNAL_SOURCE.imessage,
              kind: SIGNAL_ERROR_KIND.parse,
              publicMessage: "Apple Messages helper returned invalid data",
              cause
            })
        )
      )
    )
  )

export const makeArdenAppleMessagesReader = (options?: {
  readonly helperPath?: string | undefined
  readonly platform?: NodeJS.Platform
  readonly isAllowed?: () => Effect.Effect<boolean>
  readonly readModes?: () => Effect.Effect<AppleAppModes | undefined>
}): AppleMessagesReader => {
  const platform = options?.platform ?? process.platform
  const resolveHelper = (): string | undefined => {
    const path = options?.helperPath ?? process.env["ARDEN_APPLE_APPS_HELPER"]
    return path !== undefined && path.length > 0 ? path : undefined
  }
  const requireHelper = (): Effect.Effect<string, SignalFetchError> => {
    const helper = resolveHelper()
    if (platform !== PLATFORM.darwin || helper === undefined) {
      return Effect.fail(
        new SignalFetchError({
          source: SIGNAL_SOURCE.imessage,
          kind: SIGNAL_ERROR_KIND.unavailable,
          publicMessage: "Apple Messages helper is not available on this device"
        })
      )
    }
    return Effect.succeed(helper)
  }
  const resolveModesArg = (): Effect.Effect<ReadonlyArray<string>> => {
    if (options?.readModes !== undefined) {
      return options
        .readModes()
        .pipe(Effect.map((modes) => ["--modes", JSON.stringify(modes ?? DEFAULT_APPLE_APP_MODES)]))
    }
    const allowedEffect =
      options?.isAllowed === undefined ? Effect.succeed(true) : options.isAllowed()
    return allowedEffect.pipe(
      Effect.map((allowed) => [
        "--modes",
        JSON.stringify(
          allowed
            ? { ...DEFAULT_APPLE_APP_MODES, messages: APPLE_APP_MODE.read }
            : DEFAULT_APPLE_APP_MODES
        )
      ])
    )
  }

  return {
    isEnabled: () => {
      if (platform !== PLATFORM.darwin || resolveHelper() === undefined)
        return Effect.succeed(false)
      if (options?.isAllowed !== undefined) return options.isAllowed()
      if (options?.readModes !== undefined) {
        return options
          .readModes()
          .pipe(Effect.map((modes) => modes !== undefined && modes.messages !== APPLE_APP_MODE.off))
      }
      return Effect.succeed(true)
    },
    head: () =>
      requireHelper().pipe(
        Effect.flatMap((helper) =>
          resolveModesArg().pipe(
            Effect.flatMap((modesArg) =>
              runHelper(helper, ["messages", "since", "--head", ...modesArg])
            )
          )
        )
      ),
    since: (rowid, limit) =>
      requireHelper().pipe(
        Effect.flatMap((helper) =>
          resolveModesArg().pipe(
            Effect.flatMap((modesArg) =>
              runHelper(helper, [
                "messages",
                "since",
                "--rowid",
                String(rowid),
                "--limit",
                String(limit),
                ...modesArg
              ])
            )
          )
        )
      )
  }
}

const fallbackMessageText = (msg: AppleMessageSinceRow): string => {
  if (msg.attachments_count > 0) return `[${msg.attachments_count} attachment(s)]`
  return msg.is_reaction ? "Reacted to a message" : ""
}

const mapMessageToItem = (msg: AppleMessageSinceRow): FetchedConnectionItem | undefined => {
  const chatRef = msg.chat_ref?.trim()
  const timestamp = msg.timestamp?.trim()
  if (
    chatRef === undefined ||
    chatRef.length === 0 ||
    timestamp === undefined ||
    timestamp.length === 0
  ) {
    return undefined
  }
  const chatName = msg.chat_name ?? undefined
  const senderName = msg.sender_name ?? undefined
  const senderHandle = msg.sender ?? undefined
  const sender =
    senderName !== undefined && senderHandle !== undefined
      ? `${senderName} (${senderHandle})`
      : (senderName ?? senderHandle ?? "Unknown")
  const rawSnippet = msg.text.trim().length > 0 ? msg.text : fallbackMessageText(msg)
  return {
    source: "imessage",
    account: IMESSAGE_ACCOUNT,
    externalId: String(msg.rowid),
    threadKey: chatRef,
    title: clipLine(redactText(chatName ?? senderName ?? senderHandle ?? "iMessage", 300), 300),
    sender: clipLine(sender, 200),
    receivedAt: timestamp,
    snippet: redactText(rawSnippet, 280),
    detail: {
      rowid: msg.rowid,
      chat_ref: chatRef,
      is_group: msg.is_group,
      ...(senderHandle === undefined ? {} : { handle: senderHandle }),
      ...(msg.attachments_count > 0 ? { attachments_count: msg.attachments_count } : {}),
      ...(msg.is_reaction ? { is_reaction: true } : {})
    }
  }
}

export const imessageSignalAdapter: SignalSourceAdapter<"imessage"> = {
  source: "imessage",
  eventType: "imessage.received",
  policy: {
    transport: "local",
    baseIntervalMs: 45_000,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    cycleDeadlineMs: 10_000,
    minBackoffMs: 5_000,
    maxBackoffMs: 60_000,
    jitter: 0.1,
    respectsRetryAfter: false,
    maxTargetConcurrency: 1
  },
  available: ({ appleMessagesReady }) => appleMessagesReady,
  listTargets: Effect.fn("Signals.imessage.listTargets")(function* (deps) {
    const enabled = yield* deps.appleMessages.isEnabled()
    return enabled
      ? [{ accountKey: IMESSAGE_ACCOUNT, cursorAccount: IMESSAGE_ACCOUNT, label: "This Mac" }]
      : []
  }),
  baseline: Effect.fn("Signals.imessage.baseline")(function* (deps) {
    const res = yield* deps.appleMessages.head()
    return {
      cursor: String(res.head_rowid),
      since: undefined,
      pollAfter: undefined,
      items: []
    }
  }),
  poll: Effect.fn("Signals.imessage.poll")(function* (deps, _target, cursor) {
    const rowid = Number(cursor.cursor)
    if (!Number.isInteger(rowid) || rowid < 0) {
      const head = yield* deps.appleMessages.head()
      return {
        cursor: String(head.head_rowid),
        since: undefined,
        pollAfter: undefined,
        items: []
      }
    }
    const res = yield* deps.appleMessages.since(rowid, DEFAULT_LIMIT)
    return {
      cursor: String(res.head_rowid),
      since: undefined,
      pollAfter: undefined,
      items: res.messages.flatMap((msg) => {
        const item = mapMessageToItem(msg)
        return item === undefined ? [] : [item]
      }),
      hasMore: res.more
    }
  }),
  watch: Effect.fn("Signals.imessage.watch")(function* (_deps, onChange) {
    if (process.platform !== PLATFORM.darwin) return
    const messagesDir = join(homedir(), "Library", "Messages")
    let timer: Timer | undefined
    let watcher: ReturnType<typeof watch> | undefined
    try {
      watcher = watch(messagesDir, (_eventType, filename) => {
        const name = typeof filename === "string" ? filename : ""
        if (name.length > 0 && !name.startsWith("chat.db")) return
        timer?.cancel()
        timer = after(WATCH_DEBOUNCE_MS, () => {
          timer = undefined
          onChange()
        })
      })
      watcher.on("error", () => undefined)
    } catch {
      return
    }
    const scope = yield* Scope.Scope
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        timer?.cancel()
        watcher?.close()
      })
    )
  }),
  toTriggerEvent: (row, item) => standardItemTriggerEvent("imessage.received", row, item),
  resolveUrl: () => undefined,
  openHint: (item) => {
    const chatRef =
      typeof item.detail?.["chat_ref"] === "string" ? item.detail["chat_ref"] : item.threadKey
    return `Read the conversation with mac_messages_read_chat(chat_ref=${JSON.stringify(chatRef)}).`
  },
  sourceListingHint: "recent iMessages with connection_items_state()"
}
