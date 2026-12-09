import {
  RESOURCE_STATE,
  type ManagedFileRepositoryShape,
  type RevisionError
} from "@arden-hq/revisions/effect"
import { markdownWords } from "@arden-hq/protocol/chat"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { countOf } from "@arden-hq/std/count"
import { DateTime, Effect, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"

import type { WikiLocationAuthority } from "./authority.js"
import { FORGOTTEN_PAGE_PATH } from "./code-owned-pages.js"
import { createPage, decoder, updatePage, type WikiWrite } from "./commit-write-types.js"
import { wikiError, type WikiError } from "./errors.js"
import type { WikiChangeWriter, WikiChanges, WikiPlan } from "./page-change.js"
import { formatActivePage, parseWikiPage, reviseWikiPage } from "./page.js"
import { activeRunPages, type PageRecord, type Snapshot } from "./snapshot.js"

const MIN_CLAIM_WORDS = 4
export const MAX_CLAIM_CHARS = 300
const RETRACTIONS_KEY = "retractions"

const Said = Schema.Struct({ chat: Schema.String, at: Schema.String })
const RetractionFields = {
  id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  said: Said,
  claim: Schema.String,
  removed: Schema.Array(Schema.Struct({ path: Schema.String, line: Schema.String }))
}
const OpenRetractionSchema = Schema.Struct({ ...RetractionFields, status: Schema.Literal("open") })
const ClosedRetractionSchema = Schema.Struct({
  ...RetractionFields,
  status: Schema.Literal("closed"),
  closed: Said
})
const RetractionSchema = Schema.Union([OpenRetractionSchema, ClosedRetractionSchema])

type Retraction = typeof RetractionSchema.Type
export type OpenRetraction = typeof OpenRetractionSchema.Type

const readRetraction = (value: Schema.Json): Retraction | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(RetractionSchema)(value))

const storedRetractions = (metadata: Readonly<Record<string, Schema.Json>>) => {
  const value = metadata[RETRACTIONS_KEY]
  const stored: ReadonlyArray<Schema.Json> = value === undefined ? [] : [value].flat()
  return { stored, entries: stored.flatMap((e) => readRetraction(e) ?? []) }
}

export const openRetractions = Effect.fn("Wiki.openRetractions")(function* (
  repository: ManagedFileRepositoryShape
): Effect.fn.Return<ReadonlyArray<OpenRetraction>, RevisionError> {
  const resource = yield* repository.findByPath(FORGOTTEN_PAGE_PATH)
  if (resource === null || resource.state !== RESOURCE_STATE.active) return []
  const page = yield* parseWikiPage(decoder.decode(yield* repository.readVersion(resource))).pipe(
    Effect.option
  )
  if (Option.isNone(page)) {
    yield* Effect.logWarning(`${FORGOTTEN_PAGE_PATH} does not read; no line is guarded`)
    return []
  }
  const { stored, entries } = storedRetractions(page.value.metadata)
  const skipped = stored.length - entries.length
  if (skipped > 0)
    yield* Effect.logWarning(
      `${FORGOTTEN_PAGE_PATH}: ${countOf(skipped, "entry")} that do not read are not guarded`
    )
  return entries.filter((e): e is OpenRetraction => e.status === "open")
})

const words = new Intl.Segmenter("und", { granularity: "word" })

export const claimKey = (line: string): string | undefined => {
  const w = [...words.segment(markdownWords(line).toLowerCase())].flatMap((s) =>
    s.isWordLike === true ? [s.segment] : []
  )
  return w.length >= MIN_CLAIM_WORDS ? w.join(" ") : undefined
}

const claimKeys = (body: string): ReadonlySet<string> =>
  new Set(body.split("\n").flatMap((line) => claimKey(line) ?? []))

export const guardedLines = (
  open: ReadonlyArray<OpenRetraction>
): ReadonlyMap<string, OpenRetraction> =>
  new Map(
    open.flatMap((entry) =>
      entry.removed.flatMap(({ line }) => {
        const key = claimKey(line)
        return key === undefined ? [] : [[key, entry] as const]
      })
    )
  )

export const putBack = (
  guarded: ReadonlyMap<string, OpenRetraction>,
  before: string | undefined,
  after: string
): OpenRetraction | undefined => {
  if (guarded.size === 0) return undefined
  const had = before === undefined ? new Set<string>() : claimKeys(before)
  for (const key of claimKeys(after)) {
    const entry = had.has(key) ? undefined : guarded.get(key)
    if (entry !== undefined) return entry
  }
  return undefined
}

export const retractionRefusal = (path: string, entry: OpenRetraction): string =>
  `${path} would put back a line the owner asked to forget (entry ${entry.id} in ${FORGOTTEN_PAGE_PATH}: ${entry.claim}). ` +
  "Nothing was saved. Leave that line out; only the owner can undo the entry."

interface OwnerTurn {
  readonly sessionId: string
  readonly chat: string
  readonly authority: WikiLocationAuthority
}
interface PageChange {
  readonly path: string
  readonly before: string
  readonly after: string
}
export interface RetractionChange {
  readonly entry: Retraction
  readonly pages: ReadonlyArray<PageChange>
}

export interface WikiForgetMethods {
  readonly planForget: (input: {
    readonly lines: ReadonlyArray<string>
    readonly claim: string
    readonly turn: OwnerTurn
  }) => Effect.Effect<RetractionChange, WikiError>
  readonly forget: (input: {
    readonly lines: ReadonlyArray<string>
    readonly claim: string
    readonly turn: OwnerTurn
  }) => Effect.Effect<RetractionChange, WikiError>
  readonly planUndoForget: (input: {
    readonly id: number
    readonly turn: OwnerTurn
  }) => Effect.Effect<RetractionChange, WikiError>
  readonly undoForget: (input: {
    readonly id: number
    readonly turn: OwnerTurn
  }) => Effect.Effect<RetractionChange, WikiError>
}

const FORGOTTEN_INTRO =
  "Lines you asked Arden to forget. Arden refuses any write but yours that would put one back; ask in a chat to undo an entry. " +
  "The lines stay listed here and stay in each page's history. " +
  "Arden rewrites this page from its entries on each forget or undo, so change an entry in the frontmatter, not in this text."

const said = (t: { readonly chat: string; readonly at: string }): string =>
  `in [a chat](${t.chat}) on ${t.at.slice(0, 10)}`

const renderForgotten = (stored: ReadonlyArray<Schema.Json>): string => {
  const { entries } = storedRetractions({ [RETRACTIONS_KEY]: [...stored] })
  const unreadable = stored.length - entries.length
  return `${[
    FORGOTTEN_INTRO,
    ...(unreadable === 0
      ? []
      : [
          `${countOf(unreadable, "entry")} in this page's frontmatter ${unreadable === 1 ? "does not read, so its" : "do not read, so their"} lines are not guarded.`
        ]),
    ...entries.map((entry) =>
      [
        `## ${entry.id}. ${entry.claim}`,
        "",
        entry.status === "open"
          ? `Open. Asked ${said(entry.said)}.`
          : `Undone ${said(entry.closed)}. Asked ${said(entry.said)}.`,
        "",
        ...entry.removed.map((r) => `- \`${r.path}\`: ${r.line}`)
      ].join("\n")
    )
  ].join("\n\n")}\n`
}

const forgottenPage = (snapshot: Snapshot): PageRecord | undefined =>
  snapshot.wholeSet.find(
    (r) =>
      r.resource.path === FORGOTTEN_PAGE_PATH && r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
  )

const withEntries = (
  current: PageRecord | undefined,
  stored: ReadonlyArray<Schema.Json>
): { readonly operation: WikiWrite; readonly change: PageChange } => {
  const body = renderForgotten(stored)
  const pageId = current?.page.pageId ?? randomUUID()
  const content = formatActivePage({
    pageId,
    title: current?.page.title ?? "Forgotten",
    aliases: current?.page.aliases ?? [],
    metadata: { ...current?.page.metadata, [RETRACTIONS_KEY]: [...stored] },
    body
  })
  return {
    operation:
      current === undefined
        ? createPage(pageId, FORGOTTEN_PAGE_PATH, content)
        : updatePage(current.resource, content),
    change: { path: FORGOTTEN_PAGE_PATH, before: current?.page.body ?? "", after: body }
  }
}

const err = (
  reason: Parameters<typeof wikiError>[1],
  message: string,
  extra?: Parameters<typeof wikiError>[3]
) => wikiError("forget", reason, message, extra)

const forgetPlan = Effect.fn("Wiki.forgetPlan")(function* (
  snapshot: Snapshot,
  input: { readonly lines: ReadonlyArray<string>; readonly claim: string; readonly turn: OwnerTurn }
): Effect.fn.Return<WikiPlan<RetractionChange>, WikiError> {
  const claim = input.claim.trim().replace(/\s+/gu, " ")
  if (claim === "" || claim.length > MAX_CLAIM_CHARS)
    return yield* err(
      "invalid",
      `Give the claim as one line of 1 to ${MAX_CLAIM_CHARS} characters; it is shown whenever a write is refused for it.`
    )
  const keys = input.lines.map(claimKey)
  const short = keys.findIndex((k) => k === undefined)
  if (short >= 0)
    return yield* err(
      "invalid",
      `Line ${short + 1} has fewer than ${MIN_CLAIM_WORDS} words, so it carries no claim to guard. Pass whole page lines.`
    )
  const wanted = new Set(keys.flatMap((k) => k ?? []))
  const removed: Array<{ readonly path: string; readonly line: string }> = []
  const changes: Array<PageChange> = []
  const writes: Array<WikiWrite> = []
  for (const record of activeRunPages(snapshot.pages)) {
    const lines = record.page.body.split("\n")
    const kept = lines.filter((l) => !wanted.has(claimKey(l) ?? ""))
    const rawSummary =
      typeof record.page.metadata["summary"] === "string"
        ? record.page.metadata["summary"]
        : undefined
    const dropSummary = rawSummary !== undefined && wanted.has(claimKey(rawSummary) ?? "")
    if (kept.length === lines.length && !dropSummary) continue
    const body = kept.join("\n")
    if (body.trim() === "")
      return yield* err(
        "invalid",
        `Forgetting these lines would leave ${record.resource.path} empty. Archive that page instead.`,
        { pageId: record.page.pageId }
      )
    for (const line of lines)
      if (wanted.has(claimKey(line) ?? "")) removed.push({ path: record.resource.path, line })
    if (dropSummary && rawSummary !== undefined)
      removed.push({ path: record.resource.path, line: rawSummary })
    changes.push({ path: record.resource.path, before: record.page.body, after: body })
    const content = yield* reviseWikiPage(record.page, {
      body,
      ...(dropSummary ? { summary: "" } : {})
    }).pipe(
      Effect.mapError((cause) =>
        err("invalid", `${record.resource.path} could not be rewritten.`, {
          pageId: record.page.pageId,
          cause
        })
      )
    )
    writes.push(updatePage(record.resource, content))
  }
  const missing = keys.findIndex((k) => !removed.some((l) => claimKey(l.line) === k))
  if (missing >= 0)
    return yield* err(
      "not_found",
      `Line ${missing + 1} is on no Memory page. Pass each line exactly as a page holds it.`
    )
  const current = forgottenPage(snapshot)
  const { stored, entries } = storedRetractions(current?.page.metadata ?? {})
  const entry: OpenRetraction = {
    id: entries.reduce((last, e) => Math.max(last, e.id), 0) + 1,
    status: "open",
    said: { chat: input.turn.chat, at: DateTime.formatIso(yield* DateTime.now) },
    claim,
    removed
  }
  const page = withEntries(current, [...stored, entry])
  return {
    writes: [...writes, page.operation],
    value: { entry, pages: [...changes, page.change] },
    reason: `forget entry ${entry.id}`
  }
})

const undoPlan = Effect.fn("Wiki.undoPlan")(function* (
  snapshot: Snapshot,
  input: { readonly id: number; readonly turn: OwnerTurn }
): Effect.fn.Return<WikiPlan<RetractionChange>, WikiError> {
  const current = forgottenPage(snapshot)
  const { stored, entries } = storedRetractions(current?.page.metadata ?? {})
  const open = entries.find((e) => e.id === input.id)
  if (current === undefined || open === undefined || open.status !== "open") {
    const listed = entries.filter((e) => e.status === "open")
    return yield* err(
      "not_found",
      listed.length === 0
        ? `No entry ${input.id} is open; nothing is forgotten now.`
        : `No entry ${input.id} is open. Open entries: ${listed.map((e) => `${e.id} (${e.claim})`).join("; ")}.`
    )
  }
  const entry: Retraction = {
    ...open,
    status: "closed",
    closed: { chat: input.turn.chat, at: DateTime.formatIso(yield* DateTime.now) }
  }
  const page = withEntries(
    current,
    stored.map((e) => (readRetraction(e)?.id === input.id ? entry : e))
  )
  return {
    writes: [page.operation],
    value: { entry, pages: [page.change] },
    reason: `undo forgotten entry ${input.id}`
  }
})

export const makeWikiForgetMethods = (changes: WikiChanges): WikiForgetMethods => {
  const writer = (turn: OwnerTurn): WikiChangeWriter => ({
    operation: "forget",
    origin: { kind: "forget", sessionId: turn.sessionId },
    authority: turn.authority,
    actor: "user:chat",
    reason: "forget"
  })
  const planned = <I extends { readonly turn: OwnerTurn }>(
    plan: (s: Snapshot, i: I) => Effect.Effect<WikiPlan<RetractionChange>, WikiError>
  ) => ({
    preview: (i: I) => changes.preview(writer(i.turn), (s) => plan(s, i)),
    change: (i: I) =>
      changes.change(writer(i.turn), (s) => plan(s, i)).pipe(Effect.map(({ value }) => value))
  })
  const forget = planned(forgetPlan)
  const undo = planned(undoPlan)
  return {
    planForget: forget.preview,
    forget: forget.change,
    planUndoForget: undo.preview,
    undoForget: undo.change
  }
}
