import { quoted } from "@arden-hq/std/count"
import { machineTimeZone, parseCalendarDay } from "@arden-hq/std/time"
import { ToolExecutionError } from "@arden-hq/loop"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { DateTime, Effect, Option, Schema } from "effect"
import { boundary, CHAT_BROWSE_SCOPE, VERDICT } from "../execution/decide.js"
import { recordApplied, type CallEffects } from "../execution/tool-effect.js"
import { STORE_REASON } from "../persistence/errors.js"
import type { SessionHistoryHeader } from "../persistence/sessions/model.js"
import type { SessionQueryFailure } from "../persistence/sessions/queries.js"
import type { SessionStoreError } from "../persistence/sessions/store.js"
import type { ServerToolMetadataInput } from "./define.js"
import { refusalError } from "./refusal.js"
import type { ServerRunContext } from "./run-context.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import { runTool, writeToolMeta } from "./tool-kit.js"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const trimText = (max: number, description: string): Schema.String =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(max)).pipe(
    Schema.annotateEncoded({ description })
  )

export const sessionWriteMeta = (
  meta: Partial<ServerToolMetadataInput> &
    Pick<ServerToolMetadataInput, "display_name" | "approval_preview" | "destructive">
): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "arden_db",
    source: "_sessions",
    concurrency_group: "sessions",
    permissions: ["session"],
    idempotent: true,
    ...meta
  })

const STORE_PREVIEW: Record<SessionStoreError["reason"], string> = {
  [STORE_REASON.invalid]: "Invalid session request",
  [STORE_REASON.not_found]: "Session not found",
  [STORE_REASON.conflict]: "Session changed",
  [STORE_REASON.storage]: "Sessions unavailable"
}

export const runSessionStore = <A>(
  effect: Effect.Effect<A, SessionStoreError>,
  signal: AbortSignal,
  storagePreview?: string
): Promise<A> =>
  runTool(effect, signal, (error) =>
    toolFailure(
      error,
      storagePreview !== undefined && error.reason !== STORE_REASON.conflict
        ? storagePreview
        : STORE_PREVIEW[error.reason]
    )
  )

export const applySessionStore = <A>(
  effects: CallEffects,
  effect: Effect.Effect<A, SessionStoreError>,
  signal: AbortSignal,
  storagePreview?: string
): Promise<A> => recordApplied(effects, runSessionStore(effect, signal, storagePreview))

export const runSessionQuery = <A>(
  effect: Effect.Effect<A, SessionQueryFailure>,
  signal: AbortSignal,
  corruptPreview = "Session data is corrupt"
): Promise<A> =>
  runTool(effect, signal, (error) =>
    toolFailure(
      error,
      error.reason === STORE_REASON.corrupt ? corruptPreview : "Session unavailable"
    )
  )

export const BrowseScopeSchema = Schema.Literals(Object.values(CHAT_BROWSE_SCOPE)).annotate({
  description:
    "space (default): this chat's Space only; a chat in the Main Space already sees every chat. all_spaces: every Space and chats on none."
})

type BrowseScope = typeof BrowseScopeSchema.Type

export const permittedBrowseScope = (
  requested: BrowseScope | undefined,
  run: Pick<ServerRunContext, "authority">
): BrowseScope => {
  if (requested !== CHAT_BROWSE_SCOPE.allSpaces) return CHAT_BROWSE_SCOPE.space
  const verdict = boundary(run.authority, {
    kind: "chat_browse",
    scope: CHAT_BROWSE_SCOPE.allSpaces
  })
  if (verdict.kind !== VERDICT.allow)
    throw refusalError({
      what: "Only the user's own turn browses every Space; this run browses its own Space's chats",
      rule: "boundary",
      instead: verdict.kind === VERDICT.deny ? verdict.instead : []
    })
  return CHAT_BROWSE_SCOPE.allSpaces
}

export const spaceLabel = (spaceName: string | undefined): string =>
  spaceName === undefined ? "no Space" : `Space ${quoted(spaceName)}`

export const seesEveryChat = (
  header: Pick<SessionHistoryHeader, "spaceId" | "spaceKind">,
  run: Pick<ServerRunContext, "authority">
): boolean =>
  header.spaceId === null ||
  (header.spaceKind === SPACE_KIND.main &&
    boundary(run.authority, { kind: "chat_browse", scope: CHAT_BROWSE_SCOPE.allSpaces }).kind ===
      VERDICT.allow)

const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u
const ISO_TIMESTAMP_FORMAT =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/u

const parseDateBound = (
  raw: string,
  bound: "after" | "before",
  timezone: string = machineTimeZone()
): string | undefined => {
  const trimmed = raw.trim()
  if (ISO_DATE_ONLY.test(trimmed)) {
    if (parseCalendarDay(trimmed) === undefined) return undefined
    const zoned = DateTime.makeZoned(
      `${trimmed}T${bound === "after" ? "00:00:00.000" : "23:59:59.999"}`,
      { timeZone: timezone, adjustForTimeZone: true }
    )
    return Option.isSome(zoned) ? DateTime.formatIso(DateTime.toUtc(zoned.value)) : undefined
  }
  if (!ISO_TIMESTAMP_FORMAT.test(trimmed)) return undefined
  if (parseCalendarDay(trimmed.slice(0, 10)) === undefined) return undefined
  const parsed = DateTime.make(trimmed)
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined
}

export const resolveDateRange = (input: {
  readonly after?: string | undefined
  readonly before?: string | undefined
  readonly withinDays?: number | undefined
}): { readonly after?: string; readonly before?: string } => {
  const afterIso = input.after === undefined ? undefined : parseDateBound(input.after, "after")
  if (input.after !== undefined && afterIso === undefined)
    throw toolRefusal("Provide a valid ISO date or timestamp for after.", "Invalid after date")
  const beforeIso = input.before === undefined ? undefined : parseDateBound(input.before, "before")
  if (input.before !== undefined && beforeIso === undefined)
    throw toolRefusal("Provide a valid ISO date or timestamp for before.", "Invalid before date")
  const withinIso =
    input.withinDays === undefined
      ? undefined
      : DateTime.formatIso(DateTime.subtract(DateTime.nowUnsafe(), { days: input.withinDays }))
  let after = withinIso
  if (afterIso !== undefined) {
    if (after === undefined) after = afterIso
    else if (
      DateTime.toEpochMillis(DateTime.makeUnsafe(afterIso)) >
      DateTime.toEpochMillis(DateTime.makeUnsafe(after))
    )
      after = afterIso
  }
  if (
    after !== undefined &&
    beforeIso !== undefined &&
    DateTime.toEpochMillis(DateTime.makeUnsafe(after)) >
      DateTime.toEpochMillis(DateTime.makeUnsafe(beforeIso))
  )
    throw toolRefusal("The after date must be on or before the before date.", "Invalid date range")
  return {
    ...(after === undefined ? {} : { after }),
    ...(beforeIso === undefined ? {} : { before: beforeIso })
  }
}

export const unknownSession = (sessionRef: string): ToolExecutionError =>
  toolRefusal(
    UUID.test(sessionRef)
      ? `${sessionRef} is not a chat reference. A Memory page path is read with wiki_read_page; chat references come from session_list or session_search_transcripts.`
      : `No chat has the reference ${sessionRef}; it may have been deleted. Chat references come from session_list or session_search_transcripts. Do not retry it.`,
    "Chat not found"
  )
