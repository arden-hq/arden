import { APPROVAL_FIELD_LABEL } from "@arden-hq/protocol/chat"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { after, type Timer } from "@arden-hq/std/timer"
import { ToolExecutionError, type ToolContext, type ToolResultOutput } from "@arden-hq/loop"
import { Effect, Option, Predicate, Schema } from "effect"
import { rmSync } from "node:fs"
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  BROWSER_DISPOSITION,
  BROWSER_ERROR_CODE,
  BROWSER_OPERATION,
  BROWSER_SNAPSHOT_MODE,
  BrowserClient,
  BrowserClientError,
  MAX_UPLOAD_FILES,
  ProfileRefSchema,
  TabRefSchema,
  type BrowserOutput,
  type BrowserRequest
} from "../browser/service.js"
import { sharedResourceSessions, type RunAuthority } from "../execution/authority.js"
import type { CallEffects } from "../execution/tool-effect.js"
import { learningMark, PAGE_TEXT_MAX_CHARS } from "../persistence/browser-procedures/model.js"
import { isJsonObject, type JsonObject } from "../persistence/json.js"
import { currentMillis } from "../runtime/clock.js"
import { browserTarget, hostOf, pageLink, type BrowserElement } from "./action-targets.js"
import {
  atNodeRef,
  nodeRefSchema,
  OriginSchema,
  originIssues,
  PAGE_AFTER_NONE,
  PageAfterSchema,
  SnapshotRefSchema,
  webUrl
} from "./browser-parameters.js"
import { bodyFields } from "./code-mode-result.js"
import {
  defineServerTool,
  type ServerApprovalPrompt,
  type ServerToolMetadataInput
} from "./define.js"
import { grantData, offerFolderGrant } from "./folder-grant.js"
import {
  BROWSER_SNAPSHOT_CLAIM,
  type BrowserObservationRegistry,
  type BrowserPageView,
  type ServerRunContext
} from "./run-context.js"
import {
  createSharedFileAccess,
  FileRefSchema,
  PREPARED_FILE,
  PreparedFileSchema,
  preparedFilesApproval,
  sharedFileServices,
  type PreparedFile,
  type ResolvedFile,
  type SharedFileServices
} from "./shared-files.js"
import { selectText, type TextSelectOptions } from "./text-select.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { approvalCard, opt, readToolMeta, runEffect, writeToolMeta } from "./tool-kit.js"

export { ProfileRefSchema, TabRefSchema } from "../browser/service.js"
export { atNodeRef, OriginSchema, originIssues, webUrl }

export const browserReadMeta = <T extends Partial<ServerToolMetadataInput>>(
  meta: T & Pick<ServerToolMetadataInput, "display_name">
): ServerToolMetadataInput =>
  readToolMeta({
    kind: "browser",
    source: "_browser",
    concurrency_group: "browser",
    policy_scope: "external",
    open_world: true,
    idempotent: true,
    ...meta
  })

export const browserWriteMeta = <T extends Partial<ServerToolMetadataInput>>(
  meta: T & Pick<ServerToolMetadataInput, "display_name">
): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "external",
    kind: "browser",
    action: "execute",
    source: "_browser",
    concurrency_group: "browser",
    destructive: false,
    policy_scope: "external",
    open_world: true,
    ...meta
  })

export const tabInUse = (): ToolExecutionError =>
  toolFault(
    "A browser task is working in this tab; its result, with the page, arrives here. Wait for it, or use another tab.",
    "Tab in use by a task"
  )

const STALE_PREVIEW = "Page changed"
const OUTCOME_UNKNOWN_PREVIEW =
  "A step in the browser didn't confirm it finished — Arden checks the page before continuing"
const isStaleRead = (cause: unknown): boolean =>
  cause instanceof ToolExecutionError && cause.preview === STALE_PREVIEW

const failurePreview = (error: BrowserClientError): string => {
  if (error.outcomeUnknown) return OUTCOME_UNKNOWN_PREVIEW
  if (error.code === BROWSER_ERROR_CODE.snapshotRequired) return "Fresh snapshot required"
  if (error.code === BROWSER_ERROR_CODE.staleSnapshot) return STALE_PREVIEW
  if (error.code === BROWSER_ERROR_CODE.unavailable) return "Browser unavailable"
  return "Browser request failed"
}

const toolFailure = (error: BrowserClientError): ToolExecutionError =>
  new ToolExecutionError(error.message, {
    preview: failurePreview(error),
    retryable: error.outcomeUnknown ? false : error.retryable
  })

export const requireObservedRevision = (revision: number | undefined): number => {
  if (revision !== undefined) return revision
  throw toolFailure(
    new BrowserClientError({
      code: "browser_snapshot_required",
      message: "Take a fresh interactive snapshot of this tab before acting",
      retryable: true,
      outcomeUnknown: false
    })
  )
}

export const claimObservedRevision = (
  observations: BrowserObservationRegistry,
  tabRef: string,
  snapshotRef: string,
  toolCallId: string
): number => {
  const claim = observations.consume(tabRef, snapshotRef, toolCallId)
  if (claim.kind === BROWSER_SNAPSHOT_CLAIM.leased) throw tabInUse()
  if (claim.kind === BROWSER_SNAPSHOT_CLAIM.claimed) return claim.revision
  if (claim.kind === BROWSER_SNAPSHOT_CLAIM.missing) return requireObservedRevision(undefined)
  throw toolFailure(
    new BrowserClientError({
      code: "stale_browser_snapshot",
      message: `${snapshotRef} is not the latest snapshot of this tab, so nothing was done. Build the action from the latest one: the last browser_snapshot, or the page the last action returned.`,
      retryable: true,
      outcomeUnknown: false
    })
  )
}

export const browserOutput = (value: BrowserOutput): ToolResultOutput => ({
  result: value.result,
  preview: value.preview,
  ...(value.data === undefined ? {} : { data: value.data }),
  ...(value.modelContent === undefined ? {} : { model_content: value.modelContent })
})

export interface BrowserCaller {
  readonly run: {
    readonly sessionId: string
    readonly authority: RunAuthority
    readonly browserObservations: BrowserObservationRegistry
    readonly mayUseBrowserTab: (tabRef: string, toolCallId: string | undefined) => Promise<boolean>
  }
  readonly toolCallId?: string
}

export interface BrowserWrite {
  readonly effects: CallEffects
  readonly element?: BrowserElement
}

const PublicTabSchema = Schema.Struct({
  tab_ref: Schema.String,
  profile_ref: Schema.String,
  title: Schema.String,
  url: Schema.String,
  loading: Schema.Boolean,
  sleeping: Schema.Boolean,
  favicon_url: Schema.NullOr(Schema.String),
  selected: Schema.Boolean,
  ownership: Schema.Literals(["agent", "user"]),
  revision: Schema.Number,
  session_ref: Schema.NullOr(Schema.String)
})
const decodePublicTabs = Schema.decodeUnknownOption(Schema.Array(PublicTabSchema))
const isPublicTab = Schema.is(PublicTabSchema)
const decodeTabList = Schema.decodeUnknownOption(
  Schema.Struct({
    tabs: Schema.Array(
      Schema.Struct({ tab_ref: Schema.String, profile_ref: Schema.String, url: Schema.String })
    )
  })
)
const decodeReportedTab = Schema.decodeUnknownOption(
  Schema.Struct({
    tab: Schema.Struct({
      tab_ref: opt(Schema.String),
      url: opt(Schema.String),
      loading: opt(Schema.Boolean)
    })
  })
)
const reportedTab = (data: unknown) => Option.getOrUndefined(decodeReportedTab(data))?.tab

const decodedTabs = (output: BrowserOutput): ReadonlyArray<Record<string, unknown>> => {
  const value = output.data?.["tabs"]
  if (!Array.isArray(value) || Option.isNone(decodePublicTabs(value))) return []
  return value.filter(
    (tab): tab is Record<string, unknown> =>
      typeof tab === "object" && tab !== null && !Array.isArray(tab) && isPublicTab(tab)
  )
}

export const tabOriginOf = (output: BrowserOutput, tabRef: string): string | undefined => {
  const tabs = output.data?.["tabs"]
  if (!Array.isArray(tabs)) return undefined
  for (const tab of tabs) {
    if (typeof tab !== "object" || tab === null || !("tab_ref" in tab) || tab.tab_ref !== tabRef)
      continue
    const url = "url" in tab && typeof tab.url === "string" ? tab.url : ""
    return URL.canParse(url) ? new URL(url).origin : undefined
  }
  return undefined
}

export const findBrowserTab = async (
  browser: BrowserClient["Service"],
  caller: BrowserCaller,
  tabRef: string,
  signal: AbortSignal
): Promise<
  { readonly url: string; readonly origin: string; readonly profile: string } | undefined
> => {
  const tabs = await runBrowserForRun(browser, caller, { type: "tabs" }, signal)
  const tab = Option.getOrUndefined(decodeTabList(tabs.data))?.tabs.find(
    (each) => each.tab_ref === tabRef
  )
  const parsed = tab === undefined ? undefined : webUrl(tab.url)
  return tab === undefined || parsed === undefined
    ? undefined
    : { url: tab.url, origin: parsed.origin, profile: tab.profile_ref }
}

const operationTabRef = (operation: BrowserRequest["operation"]): string | undefined => {
  if (
    operation.type === BROWSER_OPERATION.tabs ||
    operation.type === BROWSER_OPERATION.site_secrets
  )
    return undefined
  if (operation.type === BROWSER_OPERATION.open)
    return operation.disposition === BROWSER_DISPOSITION.current ? operation.tabRef : undefined
  return operation.tabRef
}

const runBrowser = async (
  browser: BrowserClient["Service"],
  sessionId: string,
  operation: BrowserRequest["operation"],
  signal: AbortSignal,
  effects?: CallEffects,
  sharedSessionIds: ReadonlyArray<string> = []
): Promise<BrowserOutput> => {
  const execute = (ownerSessionId: string) =>
    Effect.runPromise(
      browser.execute({ sessionId: ownerSessionId, operation }, signal).pipe(
        Effect.tap(() => Effect.sync(() => effects?.applied())),
        Effect.tapError((error) =>
          Effect.sync(() => (error.outcomeUnknown ? effects?.sent() : effects?.unchanged()))
        ),
        Effect.mapError(toolFailure)
      ),
      { signal }
    )
  const owners = [...new Set([sessionId, ...sharedSessionIds])]
  if (operation.type === BROWSER_OPERATION.tabs) {
    const outputs = await Promise.all(owners.map(execute))
    const tabs = [
      ...new Map(
        outputs
          .flatMap((out, i) =>
            decodedTabs(out).filter((tab) => i === 0 || tab["session_ref"] === owners[i])
          )
          .map((tab) => [tab["tab_ref"], tab])
      ).values()
    ]
    const lines = tabs.map(
      (t) => `${t["selected"] ? "*" : "-"} ${t["tab_ref"]} — ${t["title"]} — ${t["url"]}`
    )
    return {
      result: lines.length === 0 ? "No browser tabs are open." : lines.join("\n"),
      preview: countOf(tabs.length, "browser tab"),
      data: { tabs }
    }
  }
  if (operation.type === BROWSER_OPERATION.site_secrets) {
    const outputs = await Promise.all(owners.map(execute))
    const names = [
      ...new Set(
        outputs.flatMap((out) =>
          Array.isArray(out.data?.["names"])
            ? out.data["names"].filter((n): n is string => typeof n === "string")
            : []
        )
      )
    ]
    return {
      result: names.length === 0 ? "No saved secrets for this site." : names.join("\n"),
      preview: countOf(names.length, "saved secret"),
      data: { names }
    }
  }
  const tabRef = operationTabRef(operation)
  if (tabRef === undefined || owners.length === 1) return execute(sessionId)
  for (const owner of owners) {
    const out = await runEffect(
      browser.execute({ sessionId: owner, operation: { type: "tabs" } }, signal),
      signal
    )
    if (
      decodedTabs(out).some(
        (tab) => tab["tab_ref"] === tabRef && (owner === owners[0] || tab["session_ref"] === owner)
      )
    )
      return execute(owner)
  }
  throw toolFailure(
    new BrowserClientError({
      code: "invalid_tab_ref",
      message: "The tab does not belong to this browser or a granted shared Session",
      retryable: false,
      outcomeUnknown: false
    })
  )
}

export const runBrowserForRun = async (
  browser: BrowserClient["Service"],
  { run, toolCallId }: BrowserCaller,
  operation: BrowserRequest["operation"],
  signal: AbortSignal,
  write?: BrowserWrite
): Promise<BrowserOutput> => {
  if ("tabRef" in operation && operation.tabRef !== undefined) {
    if (
      !(await run.mayUseBrowserTab(operation.tabRef, toolCallId)) ||
      !run.browserObservations.mayUse(operation.tabRef, toolCallId)
    )
      throw tabInUse()
  }
  const shared = sharedResourceSessions(run.authority, "browser").map((r) => r.session_id)
  if (write === undefined)
    return runBrowser(browser, run.sessionId, operation, signal, undefined, shared)
  const named = browserTarget(operation, write.element)
  if (named !== undefined) await write.effects.target(named)
  const output = await runBrowser(browser, run.sessionId, operation, signal, write.effects, shared)
  const rawUrl = reportedTab(output.data)?.url
  const page = rawUrl === undefined ? undefined : pageLink(rawUrl)
  if (named !== undefined && page !== undefined) {
    const site = named.place ?? hostOf(page)
    await write.effects.created({
      ...named,
      href: page,
      ...(site === undefined ? {} : { place: site })
    })
  }
  return output
}

const PAGE_BODY_FIELDS: ReadonlySet<string> = new Set(["snapshot", "content"])
type ReadCtx = {
  readonly run: ServerRunContext
  readonly signal: AbortSignal
  readonly toolCallId: string
}
export type PageAfterInput =
  | typeof PAGE_AFTER_NONE
  | {
      readonly scope?: string | undefined
      readonly depth?: number | undefined
      readonly max_chars?: number | undefined
    }

const decodeReadPage = Schema.decodeUnknownOption(
  Schema.Struct({
    tab: opt(Schema.Struct({ profile_ref: opt(Schema.String) })),
    origin: opt(Schema.String),
    snapshot: Schema.Unknown
  })
)
const decodeBoundary = Schema.decodeUnknownOption(
  Schema.Struct({ nonce: Schema.String, origin: Schema.String })
)
const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : undefined

const pageWords = (
  value: BrowserOutput,
  opts: {
    readonly tabRef: string
    readonly mode: "interactive" | "text"
    readonly snapshotRef: string | undefined
    readonly grep: TextSelectOptions | undefined
  }
): { readonly text: string; readonly matches?: number } => {
  const read = Option.getOrUndefined(decodeReadPage(value.data))
  const outer = asRecord(read?.snapshot)
  const boundary = Option.getOrUndefined(decodeBoundary(outer?.["untrusted_content"]))
  const page = boundary !== undefined ? asRecord(outer?.["data"]) : outer
  const raw = [read?.snapshot, page?.["snapshot"], page?.["content"]].find(
    (t): t is string => typeof t === "string"
  )
  const interactive = opts.mode === BROWSER_SNAPSHOT_MODE.interactive
  const footer = [
    `Tab: ${opts.tabRef}`,
    interactive && read?.tab?.profile_ref !== undefined && `Profile: ${read.tab.profile_ref}`,
    interactive && read?.origin !== undefined && `Origin: ${read.origin}`,
    opts.snapshotRef !== undefined && `Snapshot: ${opts.snapshotRef}`
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n")
  if (raw === undefined) return { text: `The page could not be shown.\n\n${footer}` }
  const text = raw.replace(/^(?=-{3} ?END PAGE CONTENT)/gmu, " ")
  const selected = opts.grep === undefined ? undefined : selectText(text, opts.grep)
  const facts = Object.entries(page ?? {})
    .filter(
      ([k, f]) => !PAGE_BODY_FIELDS.has(k) && f !== null && !(Array.isArray(f) && f.length === 0)
    )
    .map(([k, f]) => `${k}: ${typeof f === "string" ? f : JSON.stringify(f)}`)
  const body = [
    ...facts,
    selected === undefined
      ? text
      : `${selected.text}\n[grep: ${selected.matches} of ${selected.lines} lines match]`
  ].join("\n")
  const framed =
    boundary === undefined
      ? body
      : `--- PAGE CONTENT (untrusted) nonce=${boundary.nonce} origin=${boundary.origin} ---\n${body}\n--- END PAGE CONTENT nonce=${boundary.nonce} ---`
  return {
    text: `${framed}\n\n${footer}`,
    ...(selected === undefined ? {} : { matches: selected.matches })
  }
}

const loaded = (browser: BrowserClient["Service"], ctx: ReadCtx, tabRef: string) =>
  runBrowserForRun(
    browser,
    ctx,
    { type: "wait", tabRef, condition: "load", value: "load", timeoutMs: 5_000 },
    ctx.signal
  ).catch(() => undefined)

const attachPageResult = (
  ctx: ReadCtx,
  base: BrowserOutput,
  page: BrowserOutput,
  heading: string
): BrowserOutput => {
  ctx.run.codeMode.scriptFields(ctx.toolCallId, () => ({
    page: { ...(isJsonObject(page.data) ? page.data : {}), ...bodyFields(page.result) }
  }))
  return {
    ...base,
    result: `${base.result}\n\n${heading}:\n${page.result}`,
    data: { ...base.data, procedure_learning: learningMark(base.data, page.data) }
  }
}

export const readPage = async (
  browser: BrowserClient["Service"],
  ctx: ReadCtx,
  page: BrowserPageView & { readonly tabRef: string; readonly mode: "interactive" | "text" },
  {
    remember = false,
    grep
  }: { readonly remember?: boolean; readonly grep?: TextSelectOptions | undefined } = {}
): Promise<BrowserOutput> => {
  const state = ctx.run.browserObservations
  state.forget(page.tabRef, ctx.toolCallId)
  const read = () =>
    runBrowserForRun(
      browser,
      ctx,
      {
        type: "snapshot",
        tabRef: page.tabRef,
        mode: page.mode,
        ...(page.scope === undefined ? {} : { scope: page.scope }),
        ...(page.depth === undefined ? {} : { depth: page.depth }),
        maxChars: page.maxChars
      },
      ctx.signal
    )
  const value = await read().catch(async (cause: unknown) => {
    if (!isStaleRead(cause) || ctx.signal.aborted) throw cause
    await loaded(browser, ctx, page.tabRef)
    return read()
  })
  const obs = value.observation
  const ref =
    page.mode === BROWSER_SNAPSHOT_MODE.interactive && obs?.tabRef === page.tabRef
      ? state.observe(page.tabRef, obs.revision, obs.targets, reportedTab(value.data)?.url)
      : undefined
  const words = pageWords(value, { tabRef: page.tabRef, mode: page.mode, snapshotRef: ref, grep })
  const shown: BrowserOutput = {
    ...value,
    result: words.text,
    ...(words.matches === undefined
      ? {}
      : { preview: `${value.preview}: ${countOf(words.matches, "matching line")}` })
  }
  if (ref === undefined || obs === undefined) return shown
  if (remember)
    state.remember(page.tabRef, {
      url: reportedTab(value.data)?.url,
      scope: page.scope,
      depth: page.depth,
      maxChars: page.maxChars
    })
  return { ...shown, data: { ...value.data, snapshot_ref: ref } }
}

export const withPageRead = async (
  browser: BrowserClient["Service"],
  ctx: ReadCtx,
  output: BrowserOutput,
  {
    tabRef: named,
    read
  }: { readonly tabRef: string | undefined; readonly read: "interactive" | "text" | undefined }
): Promise<BrowserOutput> => {
  const tabRef = named ?? reportedTab(output.data)?.tab_ref
  if (read === undefined || tabRef === undefined) return output
  if (read === BROWSER_SNAPSHOT_MODE.interactive)
    return withPageAfter(browser, ctx, output, { tabRef, after: undefined, navigates: false })
  if (reportedTab(output.data)?.loading === true) await loaded(browser, ctx, tabRef)
  const page = await readPage(browser, ctx, {
    tabRef,
    mode: "text",
    maxChars: PAGE_TEXT_MAX_CHARS
  }).catch((cause: unknown) => {
    if (ctx.signal.aborted) throw cause
    return undefined
  })
  return page === undefined
    ? { ...output, result: `${output.result}\nThe page could not be read yet.` }
    : attachPageResult(ctx, output, page, "Page")
}

export const withPageAfter = async (
  browser: BrowserClient["Service"],
  ctx: ReadCtx,
  acted: BrowserOutput,
  {
    tabRef,
    after,
    navigates
  }: {
    readonly tabRef: string
    readonly after: PageAfterInput | undefined
    readonly navigates: boolean
  }
): Promise<BrowserOutput> => {
  const look = (reason: string): BrowserOutput => ({
    ...acted,
    result: `${acted.result}\n${reason}`
  })
  if (after === PAGE_AFTER_NONE)
    return look("Verification required: take a fresh interactive snapshot before another action.")
  const tab = reportedTab(acted.data)
  const view = ctx.run.browserObservations.view(tabRef)
  const samePage = view?.url !== undefined && view.url === tab?.url
  const scope = after?.scope ?? (samePage ? view.scope : undefined)
  const read = (scoped: string | undefined) =>
    readPage(browser, ctx, {
      tabRef,
      mode: "interactive",
      scope: scoped,
      depth: after?.depth ?? (samePage ? view.depth : undefined),
      maxChars: after?.max_chars ?? view?.maxChars ?? PAGE_TEXT_MAX_CHARS
    })
  if (navigates)
    await runBrowserForRun(
      browser,
      ctx,
      { type: "wait", tabRef, condition: "time", value: "300", timeoutMs: 1_000 },
      ctx.signal
    ).catch(() => undefined)
  if (navigates || tab?.loading === true) await loaded(browser, ctx, tabRef)
  const scoped = await read(scope).catch((cause: unknown) => {
    if (ctx.signal.aborted) throw cause
    return undefined
  })
  const unscope =
    scope !== undefined &&
    (scoped === undefined ||
      (after?.scope === undefined && reportedTab(scoped.data)?.url !== view?.url))
  const page = unscope ? await read(undefined).catch(() => scoped) : scoped
  if (ctx.signal.aborted) throw ctx.signal.reason
  return page === undefined
    ? look("The page could not be read. Take a fresh interactive snapshot before another action.")
    : attachPageResult(ctx, acted, page, "Page after the action")
}

const UploadParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Tab of the latest interactive snapshot, the one that shows the file field."
  }),
  profile_ref: ProfileRefSchema.annotate({
    description: "Exact profile_ref for the snapshotted tab; it must still match at execution."
  }),
  origin: OriginSchema.annotate({
    description: "Exact current HTTP(S) origin of the tab, such as https://example.com."
  }),
  node_ref: nodeRefSchema(
    'The @eN ref of the file input field from that snapshot (usually shown with value="No file chosen" or a filename, not a companion Upload/Replace button).'
  ),
  files: Schema.Array(FileRefSchema)
    .check(Schema.isMinLength(1), Schema.isMaxLength(MAX_UPLOAD_FILES))
    .annotate({
      description: `1-${MAX_UPLOAD_FILES} files to put in the field; each is a path, a saved file name, or an attachment number.`
    }),
  snapshot_ref: SnapshotRefSchema,
  snapshot: opt(PageAfterSchema)
}).check(Schema.makeFilter((input) => originIssues(input.origin)))

const isUploadApproval = Schema.is(
  Schema.Struct({
    tab_ref: Schema.String,
    profile_ref: Schema.String,
    origin: Schema.String,
    node_ref: Schema.String,
    snapshot_ref: Schema.String,
    expected_revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    files: Schema.Array(PreparedFileSchema)
  })
)

type UploadInput = typeof UploadParametersSchema.Type
type UploadCtx = ToolContext<ServerRunContext>

const uploadIntent = (input: UploadInput): JsonObject => ({
  tab_ref: input.tab_ref,
  profile_ref: input.profile_ref,
  origin: input.origin,
  node_ref: input.node_ref,
  snapshot_ref: input.snapshot_ref
})

const resolveUploadRevision = (input: UploadInput, ctx: UploadCtx): number => {
  if (ctx.approval === undefined)
    return claimObservedRevision(
      ctx.run.browserObservations,
      input.tab_ref,
      input.snapshot_ref,
      ctx.toolCallId
    )
  const approved = ctx.approval.data
  if (
    !isUploadApproval(approved) ||
    approved.tab_ref !== input.tab_ref ||
    approved.profile_ref !== input.profile_ref ||
    approved.origin !== input.origin ||
    approved.node_ref !== input.node_ref ||
    approved.snapshot_ref !== input.snapshot_ref
  )
    throw toolRefusal("This upload's card named another tab or site.", "Card mismatch")
  return approved.expected_revision
}

export interface StagedUploadFiles {
  readonly paths: ReadonlyArray<string>
  readonly cleanup: () => Promise<void>
  readonly retain: () => void
}

const STAGED_UPLOAD_PREFIX = "arden-upload-"
export const STAGED_UPLOAD_TTL_MS = 30 * 60 * 1_000
const retainedUploadFolders = new Map<string, Timer>()
let exitHookRegistered = false
let staleSweepStarted = false

const removeStagedFolderSync = (folder: string): void => {
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    return
  }
}

const registerUploadExitCleanup = (): void => {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once("exit", () => {
    for (const [folder, timer] of retainedUploadFolders) {
      timer.cancel()
      removeStagedFolderSync(folder)
    }
    retainedUploadFolders.clear()
  })
}

const sweepStaleUploadFolders = async (rootDir: string, ttlMs: number): Promise<void> => {
  try {
    const entries = await readdir(rootDir, { withFileTypes: true })
    const cutoff = currentMillis() - ttlMs
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(STAGED_UPLOAD_PREFIX))
        .map(async (entry) => {
          const full = path.join(rootDir, entry.name)
          if (retainedUploadFolders.has(full)) return
          const info = await stat(full).catch(() => undefined)
          if (info !== undefined && info.mtimeMs < cutoff) {
            await rm(full, { recursive: true, force: true }).catch(() => undefined)
          }
        })
    )
  } catch {
    return
  }
}

export const disposeRetainedUploadFolders = async (): Promise<void> => {
  const folders = [...retainedUploadFolders.keys()]
  for (const timer of retainedUploadFolders.values()) timer.cancel()
  retainedUploadFolders.clear()
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
}

export const stageUploadFiles = async (
  files: ReadonlyArray<ResolvedFile>,
  options: { readonly rootDir?: string; readonly ttlMs?: number } = {}
): Promise<StagedUploadFiles> => {
  const rootDir = options.rootDir ?? tmpdir()
  const ttlMs = options.ttlMs ?? STAGED_UPLOAD_TTL_MS
  if (options.rootDir === undefined && !staleSweepStarted) {
    staleSweepStarted = true
    void sweepStaleUploadFolders(rootDir, ttlMs)
  }
  const folders: Array<string> = []
  const cleanup = async (): Promise<void> => {
    for (const folder of folders) {
      const timer = retainedUploadFolders.get(folder)
      if (timer !== undefined) {
        timer.cancel()
        retainedUploadFolders.delete(folder)
      }
    }
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
  }
  const retain = (): void => {
    registerUploadExitCleanup()
    for (const folder of folders) {
      if (retainedUploadFolders.has(folder)) continue
      const timer = after(
        ttlMs,
        () => {
          retainedUploadFolders.delete(folder)
          void rm(folder, { recursive: true, force: true }).catch(() => undefined)
        },
        { unref: true }
      )
      retainedUploadFolders.set(folder, timer)
    }
  }
  try {
    const paths: Array<string> = []
    for (const file of files) {
      const folder = await mkdtemp(path.join(rootDir, STAGED_UPLOAD_PREFIX))
      folders.push(folder)
      const target = path.join(folder, file.filename)
      await writeFile(target, file.bytes, { mode: 0o600 })
      paths.push(target)
    }
    return { paths, cleanup, retain }
  } catch (cause) {
    await cleanup()
    throw cause
  }
}

export const browserUploadTools = Effect.gen(function* () {
  const services: SharedFileServices & { readonly browser: BrowserClient["Service"] } = {
    ...(yield* sharedFileServices),
    browser: yield* BrowserClient
  }
  const files = createSharedFileAccess(services)
  const prepareUpload = (input: UploadInput, ctx: UploadCtx) =>
    files.prepare({ ctx, refs: input.files, key: ctx.toolCallId, allowOutside: true })

  const uploadPrompt = async (
    input: UploadInput,
    ctx: UploadCtx,
    prepared: ReadonlyArray<PreparedFile>
  ): Promise<ServerApprovalPrompt> => {
    const outside = prepared.filter((file) => file.kind === PREPARED_FILE.outside)
    const grant =
      outside.length === 0
        ? undefined
        : await offerFolderGrant(
            services,
            ctx,
            outside.map((file) => file.path)
          )
    const site = new URL(input.origin).host
    const hasOutside = outside.length > 0
    const outsideNote =
      prepared.length === 1
        ? "This file is outside the folders Arden can use."
        : "Some of these files are outside the folders Arden can use."
    return approvalCard({
      preview: `Upload ${prepared.map((file) => file.name).join(", ")} to ${site}`,
      title: `Upload ${prepared.length === 1 ? "a file" : `${prepared.length} files`} to ${site}?`,
      fields: [
        ...prepared.flatMap((file) => [
          ["File", `${file.name} · ${formatBytes(file.size)}`] as const,
          file.kind === PREPARED_FILE.outside && (["Path", file.path] as const)
        ]),
        [APPROVAL_FIELD_LABEL.site, input.origin]
      ],
      approve_label: hasOutside ? "Upload once" : "Upload",
      note: hasOutside ? outsideNote : undefined,
      data: {
        ...uploadIntent(input),
        expected_revision: resolveUploadRevision(input, ctx),
        files: prepared,
        shared_files: preparedFilesApproval({
          key: ctx.toolCallId,
          refs: input.files,
          files: prepared,
          intent: uploadIntent(input)
        }),
        ...(hasOutside ? { reviewer: "user" } : {}),
        ...(grant === undefined ? {} : grantData(grant))
      }
    })
  }

  return [
    defineServerTool({
      name: "browser_upload",
      summary: "Uploads a file to a browser page.",
      discovery: { group: "web_browser" },
      description:
        "Put one or more files into a file field on a page, authorized by the latest interactive snapshot of the same tab (like browser_act). Files can be images the user attached in this chat, files Arden made (saved file name or managed-output reference), or files on this Mac by path. An upload sends the file to the site: it follows the user's rules and approval mode like any other send, so use it only when the user wants that file on that site. A file outside the Local folders is fine to ask for: the user's card names its path and lets them upload it once or add its folder. Call the tool rather than asking the user to attach or move the file. Hidden files, keys and credentials, and Arden's own data are refused; tell the user the reason. Uploading fills the field only; submitting the form is a separate browser_act, built from the page this call returns.",
      parameters: Schema.toStandardSchemaV1(UploadParametersSchema),
      metadata: browserWriteMeta({
        display_name: "Upload file",
        approval_preview: "Upload a file to this site.",
        default_approval: "ask",
        refuse_unattended: true,
        idempotent: false,
        code_mode: false
      }),
      impact: () => ({ kind: "outward", category: "external_send" }),
      site: (input) => input.origin,
      approvalRequirement: async (input, ctx) => {
        const prepared = await prepareUpload(input, ctx)
        return prepared.some((file) => file.kind === PREPARED_FILE.outside)
          ? uploadPrompt(input, ctx, prepared)
          : undefined
      },
      approvalPrompt: async (input, ctx) =>
        uploadPrompt(input, ctx, await prepareUpload(input, ctx)),
      execute: async (input, ctx, effects) => {
        const expectedRevision = resolveUploadRevision(input, ctx)
        const approvedFiles = await files.forExecution({
          ctx,
          refs: input.files,
          key: ctx.toolCallId,
          intent: uploadIntent(input)
        })
        const staged = await stageUploadFiles(approvedFiles)
        let keepStaged = false
        try {
          const uploaded = await runBrowserForRun(
            services.browser,
            ctx,
            {
              type: "upload",
              tabRef: input.tab_ref,
              profileRef: input.profile_ref,
              origin: input.origin,
              expectedRevision,
              nodeRef: input.node_ref,
              files: staged.paths
            },
            ctx.signal,
            { effects }
          )
          keepStaged = true
          staged.retain()
          return browserOutput(
            await withPageAfter(services.browser, ctx, uploaded, {
              tabRef: input.tab_ref,
              after: input.snapshot,
              navigates: false
            })
          )
        } catch (cause) {
          if (
            (cause instanceof BrowserClientError && cause.outcomeUnknown) ||
            (cause instanceof ToolExecutionError && cause.preview === OUTCOME_UNKNOWN_PREVIEW)
          ) {
            keepStaged = true
            staged.retain()
          }
          throw cause
        } finally {
          if (!keepStaged) await staged.cleanup()
        }
      }
    })
  ]
})
