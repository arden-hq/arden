import { ToolExecutionError, type ToolContext } from "@arden-hq/loop"
import type { WikiPage } from "@arden-hq/protocol/wiki"
import { Array as Arr, Effect, Schema } from "effect"

import type { CallEffects } from "../execution/tool-effect.js"
import { boundary, VERDICT, type Target } from "../execution/decide.js"
import { RUN_CAPABILITY } from "../execution/policy.js"
import { KNOWLEDGE_PAGE_SOFT_CHARS } from "../memory/core-memory.js"
import type { RunQueries } from "../persistence/runs/queries.js"
import type { SessionQueries } from "../persistence/sessions/queries.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import type { WikiLocationAuthority } from "../wiki/authority.js"
import { captureSaveKey } from "../wiki/capture.js"
import { WIKI_ERROR_REASON, type WikiError } from "../wiki/errors.js"
import type { WikiCommitIdentity } from "../wiki/origin.js"
import { nameKeys, namesTakenAt, normal } from "../wiki/page.js"
import type { Wiki } from "../wiki/service.js"
import {
  activeRunPages,
  pageLifecycle,
  redirectTargetAt,
  type PageRecord,
  type Snapshot
} from "../wiki/snapshot.js"
import type { ServerToolMetadataInput } from "./define.js"
import { refusalError } from "./refusal.js"
import type { ServerRunContext } from "./run-context.js"
import { readToolMeta, runTool, writeToolMeta } from "./tool-kit.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import { writeIdentity, type WikiWriteIdentity } from "./wiki-identity.js"
import { pageReceipt, pagesReceipt } from "./wiki-records.js"

export const MAX_WIKI_CONTENT_CHARS = 40_000
export const WIKI_PAGE_BUDGET_CHARS = KNOWLEDGE_PAGE_SOFT_CHARS

export const WikiPathSchema = Schema.NonEmptyString.check(Schema.isMaxLength(4_096)).annotate({
  description: "Exact relative POSIX .md path of the wiki page, such as 'projects/dex.md'."
})

export const ActiveWikiPathSchema = WikiPathSchema.annotate({
  description: "Exact relative POSIX .md path of an active page returned by Wiki search or listing."
})

export const MergedWikiPathSchema = WikiPathSchema.annotate({
  description:
    "Exact relative POSIX .md path of an active page, or of a page that was merged into another."
})

export const wikiReadMeta = (
  display_name: string,
  approval_preview: string
): ServerToolMetadataInput => readToolMeta({ display_name, approval_preview, source: "_wiki" })

export const wikiWriteMeta = <T extends Partial<ServerToolMetadataInput>>(
  meta: T & Pick<ServerToolMetadataInput, "display_name" | "approval_preview" | "destructive">
): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "arden_db",
    source: "_wiki",
    concurrency_group: "wiki_write",
    ...meta
  })

const FAILURE_INFO: Readonly<
  Record<
    WikiError["reason"],
    {
      readonly preview: string
      readonly retryable: boolean
      readonly message: (error: WikiError) => string
    }
  >
> = {
  [WIKI_ERROR_REASON.not_found]: {
    preview: "Memory page not found",
    retryable: false,
    message: (e) => `${e.message} Call wiki_list_pages and retry with an exact active page path.`
  },
  [WIKI_ERROR_REASON.conflict]: {
    preview: "Memory changed",
    retryable: true,
    message: () => "Memory changed after it was read. Read the relevant page again, then retry."
  },
  [WIKI_ERROR_REASON.blocked]: {
    preview: "Memory write blocked",
    retryable: false,
    message: (e) => e.message
  },
  [WIKI_ERROR_REASON.invalid]: {
    preview: "Invalid Memory page",
    retryable: false,
    message: (e) => `The Memory page path, metadata, or Markdown body is invalid: ${e.message}`
  },
  [WIKI_ERROR_REASON.closed]: {
    preview: "Memory closed",
    retryable: false,
    message: () => "Memory is closed because Arden is shutting down."
  },
  [WIKI_ERROR_REASON.corrupt]: {
    preview: "Memory storage failed",
    retryable: false,
    message: (e) => e.message
  },
  [WIKI_ERROR_REASON.storage]: {
    preview: "Memory storage failed",
    retryable: true,
    message: (e) => e.message
  }
}

export const wikiFailure = (error: WikiError): ToolExecutionError => {
  const info = FAILURE_INFO[error.reason]
  return new ToolExecutionError(info.message(error), {
    preview: info.preview,
    retryable: info.retryable
  })
}

export const runWiki = <A>(
  effect: Effect.Effect<A, WikiError>,
  signal: AbortSignal,
  mapError: (error: WikiError) => ToolExecutionError = wikiFailure
): Promise<A> => runTool(effect, signal, mapError)

export const loadSnapshot = (wiki: Wiki["Service"], signal: AbortSignal): Promise<Snapshot> =>
  runWiki(wiki.snapshot(), signal)

export const parseDirectory = (value: string): string | null => {
  if (value === "") return ""
  if (value.startsWith("/") || value.includes("\\")) return null
  const directory = value.endsWith("/") ? value.slice(0, -1) : value
  if (directory === "") return null
  const parts = directory.split("/")
  return parts.some((part) => part === "" || part === "." || part === "..") ? null : directory
}

const activePage = (snapshot: Snapshot, path: string): PageRecord | null => {
  const pages = activeRunPages(snapshot.pages)
  const direct = pages.find((record) => record.resource.path === path)
  if (direct !== undefined) return direct
  const wanted = normal(path)
  return pages.find((record) => nameKeys(record.resource.path).includes(wanted)) ?? null
}

export const foreignPrepSpacePagePaths = async ({
  ctx,
  sessions,
  spaces
}: {
  readonly ctx: Pick<ToolContext<ServerRunContext>, "run" | "signal">
  readonly sessions: Pick<SessionQueries["Service"], "loadHistoryHeader"> | undefined
  readonly spaces: Partial<Pick<SpaceStore["Service"], "list">> | undefined
}): Promise<ReadonlySet<string>> => {
  if (!ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep)) {
    return new Set()
  }
  if (sessions === undefined || spaces?.list === undefined) {
    throw toolRefusal(
      "Background preparation cannot verify Space Memory boundaries.",
      "Space boundary unavailable"
    )
  }
  const header = await runTool(sessions.loadHistoryHeader(ctx.run.sessionId), ctx.signal, (cause) =>
    toolFailure(
      { reason: cause.reason, message: `Could not verify Space scope: ${cause.message}` },
      "Space boundary unavailable"
    )
  )
  const ownSpaceId = header?.spaceId ?? null
  const allSpaces = await runTool(spaces.list(), ctx.signal, (cause) =>
    toolFailure(
      { reason: cause.reason, message: `Could not verify Space Memory scope: ${cause.message}` },
      "Space boundary unavailable"
    )
  )
  return new Set(
    allSpaces
      .filter(
        (space) =>
          space.page_path !== null && (ownSpaceId === null || space.space_id !== ownSpaceId)
      )
      .map((space) => space.page_path as string)
  )
}

export const readablePage = (snapshot: Snapshot, path: string): PageRecord | null =>
  activePage(snapshot, path) ?? redirectTargetAt(snapshot, path)

export const requirePage = (
  snapshot: Snapshot,
  path: string,
  find: (snapshot: Snapshot, path: string) => PageRecord | null = activePage
): PageRecord => {
  const record = find(snapshot, path)
  if (record === null) throw pageNotFound(snapshot, path)
  return record
}

export const pageNotFound = (snapshot: Snapshot, path: string): ToolExecutionError => {
  const redirected = redirectTargetAt(snapshot, path)
  if (redirected !== null)
    return toolRefusal(
      `'${path}' now redirects to '${redirected.resource.path}'. Use '${redirected.resource.path}' to change that page.`,
      "Memory page moved"
    )
  const wanted = namesTakenAt([path])
  const named = activeRunPages(snapshot.pages)
    .filter((record) => record.page.aliases.some((alias) => wanted.has(normal(alias))))
    .map((record) => record.resource.path)
    .slice(0, 3)
  const hint =
    named.length === 0
      ? "Call wiki_list_pages and retry with an exact active page path."
      : `${named.map((candidate) => `'${candidate}'`).join(", ")} lists '${path}' as an earlier name; read it if it is the page you want.`
  return toolRefusal(`No active Memory page exists at '${path}'. ${hint}`, "Memory page not found")
}

export interface ChangedPage {
  readonly pageId: string
  readonly path: string
  readonly title: string
  readonly version: string
}

export interface SavedPage<Page extends ChangedPage = ChangedPage> {
  readonly page: Page
  readonly before: string
}

type Found<Paths> = { readonly [K in keyof Paths]: PageRecord }

export interface PagesTarget<Paths> {
  readonly head: string
  readonly snapshot: Snapshot
  readonly records: Found<Paths>
  readonly identity: WikiWriteIdentity
  readonly writer: (reason: string) => {
    readonly authority: WikiLocationAuthority
    readonly commit: WikiCommitIdentity
  }
  readonly run: <A>(effect: Effect.Effect<A, WikiError>) => Promise<A>
}

export const keptPage = (
  record: PageRecord
): SavedPage<
  Pick<WikiPage, "pageId" | "path" | "title" | "version" | "aliases" | "lifecycle">
> => ({
  page: {
    pageId: record.page.pageId,
    path: record.resource.path,
    title: record.page.title,
    version: record.resource.versionId,
    aliases: record.page.aliases,
    lifecycle: pageLifecycle(record.page)
  },
  before: record.resource.versionId
})

export const changePages = async <
  const Paths extends Arr.NonEmptyReadonlyArray<string>,
  Page extends ChangedPage
>(
  {
    wiki,
    runs
  }: {
    readonly wiki: Wiki["Service"]
    readonly runs: Pick<RunQueries["Service"], "get" | "cause">
  },
  ctx: ToolContext<ServerRunContext>,
  effects: CallEffects,
  request: {
    readonly input: unknown
    readonly paths: Paths
    readonly find?: (snapshot: Snapshot, path: string) => PageRecord | null
    readonly save: (
      target: PagesTarget<Paths>
    ) => Promise<Arr.NonEmptyReadonlyArray<SavedPage<Page>>>
  }
): Promise<{
  records: Found<Paths>
  saved: readonly [SavedPage<Page>, ...SavedPage<Page>[]]
  changed: boolean
  receipt: Readonly<Record<string, unknown>> | undefined
}> => {
  const snapshot = await loadSnapshot(wiki, ctx.signal)
  const { head } = snapshot
  if (head === null) throw pageNotFound(snapshot, request.paths[0])
  const records = request.paths.map((path) => {
    const record = (request.find ?? activePage)(snapshot, path)
    if (record === null) throw pageNotFound(snapshot, path)
    return record
  }) as unknown as Found<Paths>
  const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
  const run = <A>(effect: Effect.Effect<A, WikiError>) => runWiki(effect, ctx.signal)
  const replayKey =
    identity.captureBatch === null ? undefined : captureSaveKey(ctx.run.runId, request.input)
  if (replayKey !== undefined && (await run(wiki.hasCaptureReceipt(replayKey))))
    throw toolRefusal(
      "This run already saved this exact request; nothing was saved again.",
      "Already saved"
    )
  const saved = await request.save({
    head,
    snapshot,
    records,
    identity,
    writer: (reason) => ({
      authority: identity.authority,
      commit: {
        actor: identity.actor,
        origin: identity.origin,
        reason,
        ...(replayKey === undefined ? {} : { replayKey })
      }
    }),
    run
  })
  for (const { page } of saved) ctx.run.observations.observe(page.pageId, page.version)
  const moved = saved.filter(({ page, before }) => page.version !== before)
  if (moved.length > 0) effects.applied()
  else effects.unchanged()
  const [one] = moved
  return {
    records,
    saved,
    changed: one !== undefined,
    receipt:
      moved.length === 1 && one !== undefined
        ? pageReceipt({ ctx, page: one.page, beforeVersion: one.before })
        : pagesReceipt(
            ctx,
            moved.map(({ page, before }) => ({
              ...page,
              beforeVersion: before,
              afterVersion: page.version
            }))
          )
  }
}

export const changePage = async <Page extends ChangedPage>(
  deps: Parameters<typeof changePages>[0],
  ctx: ToolContext<ServerRunContext>,
  effects: CallEffects,
  request: {
    readonly input: unknown
    readonly path: string
    readonly find?: (snapshot: Snapshot, path: string) => PageRecord | null
    readonly save: (
      target: Omit<PagesTarget<readonly [string]>, "records"> & { readonly record: PageRecord }
    ) => Promise<SavedPage<Page>>
  }
): Promise<{
  readonly record: PageRecord
  readonly page: Page
  readonly changed: boolean
  readonly receipt: Readonly<Record<string, unknown>> | undefined
}> => {
  const res = await changePages(deps, ctx, effects, {
    input: request.input,
    paths: [request.path],
    ...(request.find === undefined ? {} : { find: request.find }),
    save: async ({ records: [record], ...rest }) => [await request.save({ ...rest, record })]
  })
  return {
    record: res.records[0],
    page: res.saved[0].page,
    changed: res.changed,
    receipt: res.receipt
  }
}

export const requireOwnerTurn = async (
  sessions: Pick<SessionQueries["Service"], "loadHistoryHeader">,
  run: ServerRunContext,
  signal: AbortSignal,
  target: Extract<Target, { readonly kind: "directives" | "memory_forget" }>,
  refusalWording: { readonly unverifiedBefore: string; readonly notOwnerTurn: string }
): Promise<void> => {
  const unverified = `The current Session could not be verified before ${refusalWording.unverifiedBefore}.`
  const header = await runTool(sessions.loadHistoryHeader(run.sessionId), signal, () =>
    toolFault(unverified, "Session unavailable")
  )
  if (header === null) throw toolRefusal(unverified, "Session unavailable")
  const verdict = boundary(run.authority, target)
  if (verdict.kind !== VERDICT.allow)
    throw refusalError({
      what: refusalWording.notOwnerTurn,
      rule: "boundary",
      instead: verdict.kind === VERDICT.deny ? verdict.instead : []
    })
}
