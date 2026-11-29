import { quoted } from "@arden-hq/std/count"
import { ToolExecutionError } from "@arden-hq/loop"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { Effect, Schema } from "effect"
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

export const unknownSession = (sessionRef: string): ToolExecutionError =>
  toolRefusal(
    UUID.test(sessionRef)
      ? `${sessionRef} is not a chat reference. A Memory page path is read with wiki_read_page; chat references come from session_list or session_search_transcripts.`
      : `No chat has the reference ${sessionRef}; it may have been deleted. Chat references come from session_list or session_search_transcripts. Do not retry it.`,
    "Chat not found"
  )
