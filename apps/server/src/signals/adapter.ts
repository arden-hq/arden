import type { JsonValue } from "@arden-hq/protocol"
import type { GoogleAccount } from "@arden-hq/protocol/google"
import type { McpServer } from "@arden-hq/protocol/mcp"
import {
  SIGNAL_ERROR_KIND,
  SIGNAL_SOURCES,
  type SignalErrorKind,
  type SignalSource
} from "@arden-hq/protocol/signals"
import { SignalErrorKindSchema, SignalSourceSchema } from "@arden-hq/protocol/effect/signals"
import { clipLine } from "@arden-hq/std/text"
import { Effect, Schema, type Scope } from "effect"
import {
  GOOGLE_API_ERROR_REASON,
  GOOGLE_CONNECTION_REASON,
  GOOGLE_DIAGNOSTIC,
  GoogleConnectionError
} from "../google/errors.js"
import type { GoogleConnections } from "../google/service.js"
import type { McpConnections } from "../mcp/service.js"
import type {
  AutomationTriggerEvent,
  ConnectionItemFeedRow,
  ObjectTouch
} from "../persistence/automations/model.js"
import type {
  ConnectionItem,
  ConnectionItemStore,
  FetchedConnectionItem
} from "../persistence/connections/store.js"

export class SignalFetchError extends Schema.TaggedError<SignalFetchError>()("SignalFetchError", {
  source: SignalSourceSchema,
  kind: SignalErrorKindSchema,
  publicMessage: Schema.String,
  retryAfterMs: Schema.optionalKey(Schema.Number),
  cause: Schema.optionalKey(Schema.Defect())
}) {}

export type SignalTransportClass = "remote" | "local"

export interface SignalPollPolicy {
  readonly transport: SignalTransportClass
  readonly baseIntervalMs: number
  readonly requestTimeoutMs: number
  readonly cycleDeadlineMs: number
  readonly minBackoffMs: number
  readonly maxBackoffMs: number
  readonly jitter: number
  readonly respectsRetryAfter: boolean
  readonly maxTargetConcurrency: number
}

export interface SignalTarget {
  readonly accountKey: string
  readonly cursorAccount: string
  readonly label: string
}

export interface SignalCursorState {
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly pollAfter: string | undefined
  readonly watchedFrom: string | undefined
  readonly lastFetchedAt: string | undefined
  readonly lastError: string | undefined
  readonly lastErrorKind: SignalErrorKind | undefined
  readonly consecutiveFailures: number
  readonly nextPollAt: string | undefined
  readonly needsBaseline: boolean
}

export type SignalBaselineReason = "initial" | "reenable"

export interface SignalFetchOutcome {
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly pollAfter: string | undefined
  readonly items: ReadonlyArray<FetchedConnectionItem>
  readonly hasMore?: boolean
}

export interface AppleMessageSinceRow {
  readonly rowid: number
  readonly guid?: string | undefined
  readonly chat_ref?: string | null | undefined
  readonly chat_name?: string | null | undefined
  readonly is_group: boolean
  readonly sender?: string | null | undefined
  readonly sender_name?: string | null | undefined
  readonly text: string
  readonly timestamp?: string | null | undefined
  readonly attachments_count: number
  readonly is_reaction: boolean
}

export interface AppleMessagesSinceResult {
  readonly head_rowid: number
  readonly more: boolean
  readonly messages: ReadonlyArray<AppleMessageSinceRow>
}

export interface AppleMessagesReader {
  readonly isEnabled: () => Effect.Effect<boolean>
  readonly head: () => Effect.Effect<AppleMessagesSinceResult, SignalFetchError>
  readonly since: (
    rowid: number,
    limit: number
  ) => Effect.Effect<AppleMessagesSinceResult, SignalFetchError>
}

export interface SignalAdapterDeps {
  readonly google: Pick<GoogleConnections["Service"], "list" | "request">
  readonly mcp: Pick<McpConnections["Service"], "snapshot" | "presetAccessToken" | "github">
  readonly store: Pick<ConnectionItemStore["Service"], "threadOwned">
  readonly appleMessages: AppleMessagesReader
  readonly fetch: typeof globalThis.fetch
}

export type SignalItemFields = {
  readonly item_id: string
  readonly title: string
  readonly sender: string
  readonly received_at: string
  readonly snippet: string
}

export interface SignalItemUrlContext {
  readonly gmailAddresses: ReadonlyMap<string, string>
}

export interface SignalAvailabilityContext {
  readonly googleAccounts: ReadonlyArray<GoogleAccount>
  readonly mcpServers: ReadonlyArray<McpServer>
  readonly githubConnected: boolean
  readonly appleMessagesReady: boolean
}

export interface SignalSourceAdapter<S extends SignalSource = SignalSource> {
  readonly source: S
  readonly eventType: (typeof SIGNAL_SOURCES)[S]["eventType"]
  readonly policy: SignalPollPolicy
  readonly available: (context: SignalAvailabilityContext) => boolean
  readonly listTargets: (
    deps: SignalAdapterDeps
  ) => Effect.Effect<ReadonlyArray<SignalTarget>, SignalFetchError>
  readonly baseline: (
    deps: SignalAdapterDeps,
    target: SignalTarget,
    reason: SignalBaselineReason
  ) => Effect.Effect<SignalFetchOutcome, SignalFetchError>
  readonly poll: (
    deps: SignalAdapterDeps,
    target: SignalTarget,
    cursor: SignalCursorState
  ) => Effect.Effect<SignalFetchOutcome, SignalFetchError>
  readonly watch?: (
    deps: SignalAdapterDeps,
    onChange: () => void
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly toTriggerEvent: (
    row: ConnectionItemFeedRow,
    item: SignalItemFields
  ) => AutomationTriggerEvent | undefined
  readonly resolveUrl: (
    item: Pick<ConnectionItem, "account" | "threadKey" | "externalId" | "detail">,
    context: SignalItemUrlContext
  ) => string | undefined
  readonly openHint: (item: ConnectionItem, context: SignalItemUrlContext) => string | undefined
  readonly sourceListingHint: string
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " "
}

const CODE_WORDS =
  /\b(codes?|passcode|pin|otp|one-time|verification|verify|2fa|two-factor|2-step|log ?in|sign-?in)\b/i

export const redactText = (text: string, max: number): string => {
  const plain = text
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, "$1")
    .replace(/(?<![\w/:.+=-])(?=[\w/+=-]*\d)(?=[\w/+=-]*[A-Za-z])[\w/+=-]{20,}/g, "[redacted]")
    .replace(/\b\d{3}[- ]\d{3}\b|\b\d{5,}\b/g, "[number]")
  const coded = CODE_WORDS.test(plain)
    ? plain
        .replace(/\b\d{4}\b/g, "[number]")
        .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8}\b/g, "[redacted]")
    : plain
  return clipLine(coded, max)
}

export const applyJitter = (
  baseMs: number,
  jitter: number,
  random: () => number = Math.random
): number => {
  if (jitter <= 0) return Math.max(1, Math.round(baseMs))
  const factor = 1 + (random() * 2 - 1) * jitter
  return Math.max(1, Math.round(baseMs * factor))
}

export const standardItemTriggerEvent = (
  eventType: (typeof SIGNAL_SOURCES)[SignalSource]["eventType"],
  row: ConnectionItemFeedRow,
  item: SignalItemFields,
  extra?: {
    readonly itemFields?: Readonly<Record<string, JsonValue>>
    readonly touches?: ObjectTouch
  }
): AutomationTriggerEvent => ({
  eventType,
  eventKey: row.itemId,
  producedBy: null,
  chainDepth: 0,
  ...(extra?.touches === undefined ? {} : { touches: extra.touches }),
  context: {
    item: extra?.itemFields === undefined ? item : { ...item, ...extra.itemFields }
  }
})

export const mapGoogleSignalError = (
  source: SignalSource,
  fallbackMessage: string,
  cause: unknown
): SignalFetchError => {
  if (cause instanceof SignalFetchError) return cause
  if (cause instanceof GoogleConnectionError) {
    const diag = cause.diagnostic
    if (diag.kind === GOOGLE_DIAGNOSTIC.http) {
      if (diag.status === 401) {
        return new SignalFetchError({
          source,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: cause.message,
          cause
        })
      }
      if (diag.reason === GOOGLE_API_ERROR_REASON.rateLimit || diag.status === 429) {
        return new SignalFetchError({
          source,
          kind: SIGNAL_ERROR_KIND.rateLimit,
          publicMessage: cause.message,
          ...(diag.retryAfterMs === undefined ? {} : { retryAfterMs: diag.retryAfterMs }),
          cause
        })
      }
      if (diag.status === 403 || diag.reason === GOOGLE_API_ERROR_REASON.auth) {
        return new SignalFetchError({
          source,
          kind: SIGNAL_ERROR_KIND.permission,
          publicMessage: cause.message,
          cause
        })
      }
      return new SignalFetchError({
        source,
        kind: SIGNAL_ERROR_KIND.network,
        publicMessage: cause.message,
        ...(diag.retryAfterMs === undefined ? {} : { retryAfterMs: diag.retryAfterMs }),
        cause
      })
    }
    if (
      cause.reason === GOOGLE_CONNECTION_REASON.authRequired ||
      cause.reason === GOOGLE_CONNECTION_REASON.notConfigured
    ) {
      return new SignalFetchError({
        source,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: cause.message,
        cause
      })
    }
    if (cause.reason === GOOGLE_CONNECTION_REASON.accessDenied) {
      return new SignalFetchError({
        source,
        kind: SIGNAL_ERROR_KIND.permission,
        publicMessage: cause.message,
        cause
      })
    }
    if (cause.reason === GOOGLE_CONNECTION_REASON.invalidResponse) {
      return new SignalFetchError({
        source,
        kind: SIGNAL_ERROR_KIND.parse,
        publicMessage: cause.message,
        cause
      })
    }
    return new SignalFetchError({
      source,
      kind: SIGNAL_ERROR_KIND.network,
      publicMessage: cause.message,
      cause
    })
  }
  return new SignalFetchError({
    source,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: fallbackMessage,
    cause
  })
}
