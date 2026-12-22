import type { TextSelection, TextSelectOptions } from "../content/content.js"
import { countOf } from "@arden-hq/std/count"
import { ToolExecutionError, type ToolResultOutput } from "@arden-hq/loop"
import { Effect, Option, Predicate, Schema } from "effect"

import { BrowserProcedures } from "../browser/procedures/service.js"
import {
  BROWSER_AFTER_SETTLE,
  BROWSER_DISPOSITION,
  BROWSER_ERROR_CODE,
  BROWSER_OPERATION,
  BROWSER_SNAPSHOT_MODE,
  BrowserClient,
  BrowserClientError,
  type AfterSnapshot,
  type BrowserOutput,
  type BrowserRequest
} from "../browser/service.js"
import { sharedResourceSessions, type RunAuthority } from "../execution/authority.js"
import type { CallEffects } from "../execution/tool-effect.js"
import { learningMark, PAGE_TEXT_MAX_CHARS } from "../persistence/browser-procedures/model.js"
import { isJsonObject } from "../persistence/json.js"
import { browserTarget, hostOf, pageLink, type BrowserElement } from "./action-targets.js"
import {
  atNodeRef,
  OriginSchema,
  originIssues,
  PAGE_AFTER_NONE,
  webUrl
} from "./browser-parameters.js"
import { bodyFields } from "./code-mode-result.js"
import type { ServerToolMetadataInput } from "./define.js"
import {
  BROWSER_SNAPSHOT_CLAIM,
  type BrowserObservationRegistry,
  type BrowserPageView,
  type ServerRunContext
} from "./run-context.js"
import { selectText, selectionData, selectionFields } from "./text-select.js"
import { toolFault } from "./tool-failure.js"
import { opt, readToolMeta, writeToolMeta } from "./tool-kit.js"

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
export const OUTCOME_UNKNOWN_PREVIEW =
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
      Schema.Struct({
        tab_ref: Schema.String,
        profile_ref: Schema.String,
        url: Schema.String,
        revision: Schema.Number
      })
    )
  })
)
export interface ReportedTab {
  readonly tab_ref?: string | undefined
  readonly url?: string | undefined
  readonly loading?: boolean | undefined
  readonly profile_ref?: string | undefined
  readonly revision?: number | undefined
}
const decodeReportedTab = Schema.decodeUnknownOption(
  Schema.Struct({
    tab: Schema.Struct({
      tab_ref: opt(Schema.String),
      url: opt(Schema.String),
      loading: opt(Schema.Boolean),
      profile_ref: opt(Schema.String),
      revision: opt(Schema.Int)
    })
  })
)
export const reportedTab = (data: unknown): ReportedTab | undefined =>
  Option.getOrUndefined(decodeReportedTab(data))?.tab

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
  | {
      readonly url: string
      readonly origin: string
      readonly profile: string
      readonly revision: number
    }
  | undefined
> => {
  const tabs = await runBrowserForRun(browser, caller, { type: "tabs" }, signal)
  const tab = Option.getOrUndefined(decodeTabList(tabs.data))?.tabs.find(
    (each) => each.tab_ref === tabRef
  )
  const parsed = tab === undefined ? undefined : webUrl(tab.url)
  return tab === undefined || parsed === undefined
    ? undefined
    : { url: tab.url, origin: parsed.origin, profile: tab.profile_ref, revision: tab.revision }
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

const isOutcomeUnknownOutput = (value: unknown): boolean => {
  if (!Predicate.isObject(value) || Array.isArray(value)) return false
  const data = value["data"]
  if (!Predicate.isObject(data) || Array.isArray(data)) return false
  return data["outcome_unknown"] === true || data["stopped_reason"] === "outcome_unknown"
}

const runBrowser = async (
  browser: BrowserClient["Service"],
  sessionId: string,
  operation: BrowserRequest["operation"],
  signal: AbortSignal,
  observations: BrowserObservationRegistry,
  effects?: CallEffects,
  sharedSessionIds: ReadonlyArray<string> = []
): Promise<BrowserOutput> => {
  const withEffects = <A>(effect: Effect.Effect<A, BrowserClientError>) =>
    Effect.runPromise(
      effect.pipe(
        Effect.tap((value) =>
          Effect.sync(() => (isOutcomeUnknownOutput(value) ? effects?.sent() : effects?.applied()))
        ),
        Effect.tapError((error) =>
          Effect.sync(() => (error.outcomeUnknown ? effects?.sent() : effects?.unchanged()))
        ),
        Effect.onInterrupt(() => Effect.sync(() => effects?.sent())),
        Effect.mapError(toolFailure)
      )
    )
  const execute = (ownerSessionId: string) =>
    withEffects(browser.execute({ sessionId: ownerSessionId, operation }, signal))
  const owners = [...new Set([sessionId, ...sharedSessionIds])]
  if (operation.type === BROWSER_OPERATION.tabs) {
    const outputs = await Promise.all(owners.map(execute))
    const tabs = [
      ...new Map(
        outputs
          .flatMap((out, i) => {
            const owner = owners[i]
            return decodedTabs(out)
              .filter((tab) => i === 0 || tab["session_ref"] === owner)
              .map((tab) => {
                if (typeof tab["tab_ref"] === "string" && owner !== undefined)
                  observations.rememberOwner(tab["tab_ref"], owner)
                return tab
              })
          })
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
  const findAndRun = Effect.gen(function* () {
    for (const owner of owners) {
      const out = yield* browser.execute({ sessionId: owner, operation: { type: "tabs" } }, signal)
      if (
        decodedTabs(out).some(
          (tab) =>
            tab["tab_ref"] === tabRef && (owner === owners[0] || tab["session_ref"] === owner)
        )
      ) {
        observations.rememberOwner(tabRef, owner)
        const result = yield* browser.execute({ sessionId: owner, operation }, signal)
        if (operation.type === BROWSER_OPERATION.close) observations.forgetOwner(tabRef)
        return result
      }
    }
    return yield* Effect.fail(
      new BrowserClientError({
        code: "invalid_tab_ref",
        message: "The tab does not belong to this browser or a granted shared Session",
        retryable: false,
        outcomeUnknown: false
      })
    )
  })
  const cached = observations.ownerOf(tabRef)
  if (cached !== undefined && owners.includes(cached)) {
    return withEffects(
      browser.execute({ sessionId: cached, operation }, signal).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (operation.type === BROWSER_OPERATION.close) observations.forgetOwner(tabRef)
          })
        ),
        Effect.catchIf(
          (error) => error.code === BROWSER_ERROR_CODE.invalidTabRef,
          () => Effect.sync(() => observations.forgetOwner(tabRef)).pipe(Effect.andThen(findAndRun))
        )
      )
    )
  }
  return withEffects(findAndRun)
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
    return runBrowser(
      browser,
      run.sessionId,
      operation,
      signal,
      run.browserObservations,
      undefined,
      shared
    )
  const named = browserTarget(operation, write.element)
  if (named !== undefined) await write.effects.target(named)
  const output = await runBrowser(
    browser,
    run.sessionId,
    operation,
    signal,
    run.browserObservations,
    write.effects,
    shared
  )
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

const pageWords = async (
  value: BrowserOutput,
  opts: {
    readonly tabRef: string
    readonly mode: "interactive" | "text"
    readonly snapshotRef: string | undefined
    readonly grep: TextSelectOptions | undefined
    readonly signal: AbortSignal
  }
): Promise<{ readonly text: string; readonly selection?: TextSelection }> => {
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
  const selected =
    opts.grep === undefined ? undefined : await selectText(text, opts.grep, opts.signal)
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
    ...(selected === undefined ? {} : { selection: selected })
  }
}

const loaded = (browser: BrowserClient["Service"], ctx: ReadCtx, tabRef: string) =>
  runBrowserForRun(
    browser,
    ctx,
    { type: "wait", tabRef, condition: "load", value: "load", timeoutMs: 5_000 },
    ctx.signal
  ).catch(() => undefined)

const EmbeddedAfterPageSchema = Schema.Struct({
  result: Schema.String,
  data: Schema.Record(Schema.String, Schema.Unknown)
})
const decodeEmbeddedAfterPage = Schema.decodeUnknownOption(EmbeddedAfterPageSchema)

const stripAfterData = (
  data: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> | undefined => {
  if (data === undefined) return undefined
  const { after_page: _afterPage, page_error: _pageError, ...rest } = data
  return rest
}

const withData = (
  output: BrowserOutput,
  data: Readonly<Record<string, unknown>> | undefined
): BrowserOutput => {
  const { data: _old, ...rest } = output
  return data === undefined ? rest : { ...rest, data }
}

const mergedLearning = (
  baseData: Readonly<Record<string, unknown>> | undefined,
  pageData: Readonly<Record<string, unknown>> | undefined,
  embedded: boolean
) => {
  if (embedded) {
    const hasBase = baseData?.["procedure_learning"] !== undefined
    const hasPage = pageData?.["procedure_learning"] !== undefined
    if (hasBase && hasPage) return learningMark(baseData, pageData)
    if (hasBase) return learningMark(baseData)
  }
  return learningMark(baseData, pageData)
}

export const learningOption = async (
  procedures: BrowserProcedures["Service"] | undefined
): Promise<{ readonly captureLearning?: false }> => {
  if (procedures === undefined) return {}
  const enabled = await Promise.resolve()
    .then(() => Effect.runPromise(procedures.learningEnabled()))
    .catch(() => false)
  return enabled ? {} : { captureLearning: false }
}

const pagePayloadOf = (data: unknown): Readonly<Record<string, unknown>> | undefined => {
  const read = Option.getOrUndefined(decodeReadPage(data))
  const outer = asRecord(read?.snapshot)
  const boundary = Option.getOrUndefined(decodeBoundary(outer?.["untrusted_content"]))
  return boundary !== undefined ? asRecord(outer?.["data"]) : outer
}

const isPageTruncated = (data: unknown): boolean => {
  const root = asRecord(data)
  if (root?.["truncated"] === true) return true
  const page = pagePayloadOf(data)
  return page?.["truncated"] === true
}

const isPageScoped = (data: unknown, requestedScoped: boolean): boolean => {
  if (requestedScoped) return true
  const page = pagePayloadOf(data)
  return typeof page?.["scope"] === "string" || typeof page?.["depth"] === "number"
}

export const afterSnapshotForAction = (
  ctx: { readonly run: ServerRunContext },
  {
    tabRef,
    after,
    navigates
  }: {
    readonly tabRef: string
    readonly after: PageAfterInput | undefined
    readonly navigates: boolean
  }
): AfterSnapshot | undefined => {
  if (after === PAGE_AFTER_NONE) return undefined
  const view = ctx.run.browserObservations.view(tabRef)
  const currentUrl =
    ctx.run.browserObservations.latest(tabRef)?.url ?? ctx.run.browserObservations.lastUrl(tabRef)
  const samePage = view?.url !== undefined && currentUrl !== undefined && currentUrl === view.url
  const scope = after?.scope ?? (samePage ? view.scope : undefined)
  const depth = after?.depth ?? (samePage ? view.depth : undefined)
  const maxChars = after?.max_chars ?? view?.maxChars ?? PAGE_TEXT_MAX_CHARS
  return {
    mode: BROWSER_SNAPSHOT_MODE.interactive,
    ...(scope === undefined
      ? {}
      : {
          scope,
          fallbackUnscoped: true,
          ...(after?.scope === undefined && view?.url !== undefined && view.url.length > 0
            ? { previousUrl: view.url }
            : {})
        }),
    ...(depth === undefined ? {} : { depth }),
    maxChars,
    settle: navigates ? BROWSER_AFTER_SETTLE.auto : BROWSER_AFTER_SETTLE.none
  }
}

export const afterSnapshotForRead = (
  ctx: { readonly run: ServerRunContext },
  {
    tabRef,
    read,
    keepView = false
  }: {
    readonly tabRef: string | undefined
    readonly read: "interactive" | "text" | undefined
    readonly keepView?: boolean
  }
): AfterSnapshot | undefined => {
  if (read === undefined) return undefined
  if (read === BROWSER_SNAPSHOT_MODE.text) {
    return {
      mode: BROWSER_SNAPSHOT_MODE.text,
      maxChars: PAGE_TEXT_MAX_CHARS,
      settle: BROWSER_AFTER_SETTLE.load
    }
  }
  const view = tabRef === undefined ? undefined : ctx.run.browserObservations.view(tabRef)
  const currentUrl =
    tabRef === undefined
      ? undefined
      : (ctx.run.browserObservations.latest(tabRef)?.url ??
        ctx.run.browserObservations.lastUrl(tabRef))
  const samePage =
    keepView && view?.url !== undefined && currentUrl !== undefined && currentUrl === view.url
  const scope = samePage ? view.scope : undefined
  const depth = samePage ? view.depth : undefined
  return {
    mode: BROWSER_SNAPSHOT_MODE.interactive,
    ...(scope === undefined
      ? {}
      : {
          scope,
          fallbackUnscoped: true,
          ...(view?.url !== undefined && view.url.length > 0 ? { previousUrl: view.url } : {})
        }),
    ...(depth === undefined ? {} : { depth }),
    maxChars: view?.maxChars ?? PAGE_TEXT_MAX_CHARS,
    settle: BROWSER_AFTER_SETTLE.load
  }
}

const attachPageResult = (
  ctx: ReadCtx,
  base: BrowserOutput,
  page: BrowserOutput,
  heading: string,
  embedded = false
): BrowserOutput => {
  ctx.run.codeMode.scriptFields(ctx.toolCallId, () => ({
    page: { ...(isJsonObject(page.data) ? page.data : {}), ...bodyFields(page.result) }
  }))
  return {
    ...base,
    result: `${base.result}\n\n${heading}:\n${page.result}`,
    data: { ...base.data, procedure_learning: mergedLearning(base.data, page.data, embedded) }
  }
}

export const attachExistingPage = (
  ctx: ReadCtx,
  base: BrowserOutput,
  page: BrowserOutput,
  heading = "Page after the action"
): BrowserOutput => attachPageResult(ctx, base, page, heading)

const formatEmbeddedPage = async (
  ctx: ReadCtx,
  output: BrowserOutput,
  {
    tabRef,
    mode,
    heading,
    requestedScoped = false
  }: {
    readonly tabRef: string
    readonly mode: "interactive" | "text"
    readonly heading: string
    readonly requestedScoped?: boolean
  }
): Promise<BrowserOutput | undefined> => {
  const embedded = Option.getOrUndefined(decodeEmbeddedAfterPage(output.data?.["after_page"]))
  if (embedded === undefined) return undefined
  const state = ctx.run.browserObservations
  state.forget(tabRef, ctx.toolCallId)
  const obs = output.observation
  const pageUrl = reportedTab(embedded.data)?.url ?? reportedTab(output.data)?.url
  const ref =
    mode === BROWSER_SNAPSHOT_MODE.interactive && obs?.tabRef === tabRef
      ? state.observe(tabRef, obs.revision, obs.targets, pageUrl)
      : undefined
  const pageOutput: BrowserOutput = {
    result: embedded.result,
    preview: output.preview,
    data: embedded.data,
    ...(obs === undefined ? {} : { observation: obs })
  }
  const words = await pageWords(pageOutput, {
    tabRef,
    mode,
    snapshotRef: ref,
    grep: undefined,
    signal: ctx.signal
  })
  const pageData = ref === undefined ? embedded.data : { ...embedded.data, snapshot_ref: ref }
  if (ref !== undefined)
    state.setText(tabRef, ref, words.text, {
      data: pageData,
      scoped: isPageScoped(embedded.data, requestedScoped),
      truncated: isPageTruncated(embedded.data)
    })
  const cleanedBase = withData(output, stripAfterData(output.data))
  return attachPageResult(
    ctx,
    cleanedBase,
    { ...pageOutput, result: words.text, data: pageData },
    heading,
    true
  )
}

export const readPage = async (
  browser: BrowserClient["Service"],
  ctx: ReadCtx,
  page: BrowserPageView & { readonly tabRef: string; readonly mode: "interactive" | "text" },
  {
    remember = false,
    grep,
    captureLearning
  }: {
    readonly remember?: boolean
    readonly grep?: TextSelectOptions | undefined
    readonly captureLearning?: boolean | undefined
  } = {}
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
        maxChars: page.maxChars,
        ...(captureLearning === undefined ? {} : { captureLearning })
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
  const words = await pageWords(value, {
    tabRef: page.tabRef,
    mode: page.mode,
    snapshotRef: ref,
    grep,
    signal: ctx.signal
  })
  let shown: BrowserOutput = { ...value, result: words.text }
  if (words.selection !== undefined) {
    const selection = {
      ...words.selection,
      truncated: words.selection.truncated || isPageTruncated(value.data)
    }
    const { snapshot: _page, ...metadata } = value.data ?? {}
    shown = {
      ...shown,
      data: { ...metadata, ...selectionData(selection), truncated: selection.truncated },
      preview: `${value.preview}: ${countOf(selection.matches, "matching line")}`
    }
    ctx.run.codeMode.scriptFields(ctx.toolCallId, () => selectionFields(selection))
    ctx.run.offerSource?.(ctx.toolCallId, selection.passages)
  }
  if (ref === undefined || obs === undefined) return shown
  const dataWithRef = { ...shown.data, snapshot_ref: ref }
  if (grep === undefined)
    state.setText(page.tabRef, ref, words.text, {
      data: dataWithRef,
      scoped: isPageScoped(value.data, page.scope !== undefined || page.depth !== undefined),
      truncated: isPageTruncated(value.data)
    })
  if (remember)
    state.remember(page.tabRef, {
      url: reportedTab(value.data)?.url,
      scope: page.scope,
      depth: page.depth,
      maxChars: page.maxChars
    })
  return { ...shown, data: dataWithRef }
}

export const withPageRead = async (
  browser: BrowserClient["Service"],
  ctx: ReadCtx,
  output: BrowserOutput,
  {
    tabRef: named,
    read,
    captureLearning
  }: {
    readonly tabRef: string | undefined
    readonly read: "interactive" | "text" | undefined
    readonly captureLearning?: boolean | undefined
  }
): Promise<BrowserOutput> => {
  const tabRef = named ?? reportedTab(output.data)?.tab_ref
  if (read === undefined || tabRef === undefined) return output
  if (read === BROWSER_SNAPSHOT_MODE.interactive)
    return withPageAfter(browser, ctx, output, {
      tabRef,
      after: undefined,
      navigates: false,
      captureLearning
    })
  const embedded = await formatEmbeddedPage(ctx, output, { tabRef, mode: "text", heading: "Page" })
  if (embedded !== undefined) return embedded
  if (typeof output.data?.["page_error"] === "string") {
    ctx.run.browserObservations.forget(tabRef, ctx.toolCallId)
    return {
      ...withData(output, stripAfterData(output.data)),
      result: `${output.result}\nThe page could not be read yet.`
    }
  }
  if (reportedTab(output.data)?.loading === true) await loaded(browser, ctx, tabRef)
  const page = await readPage(
    browser,
    ctx,
    {
      tabRef,
      mode: "text",
      maxChars: PAGE_TEXT_MAX_CHARS
    },
    { captureLearning }
  ).catch((cause: unknown) => {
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
    navigates,
    captureLearning
  }: {
    readonly tabRef: string
    readonly after: PageAfterInput | undefined
    readonly navigates: boolean
    readonly captureLearning?: boolean | undefined
  }
): Promise<BrowserOutput> => {
  const look = (reason: string, data = acted.data): BrowserOutput => ({
    ...withData(acted, data),
    result: `${acted.result}\n${reason}`
  })
  if (after === PAGE_AFTER_NONE)
    return look("Verification required: take a fresh interactive snapshot before another action.")
  const embedded = await formatEmbeddedPage(ctx, acted, {
    tabRef,
    mode: "interactive",
    heading: "Page after the action",
    requestedScoped: after?.scope !== undefined || after?.depth !== undefined
  })
  if (embedded !== undefined) return embedded
  if (typeof acted.data?.["page_error"] === "string") {
    ctx.run.browserObservations.forget(tabRef, ctx.toolCallId)
    return look(
      "The page could not be read. Take a fresh interactive snapshot before another action.",
      stripAfterData(acted.data)
    )
  }
  const tab = reportedTab(acted.data)
  const view = ctx.run.browserObservations.view(tabRef)
  const samePage = view?.url !== undefined && view.url === tab?.url
  const scope = after?.scope ?? (samePage ? view.scope : undefined)
  const read = (scoped: string | undefined) =>
    readPage(
      browser,
      ctx,
      {
        tabRef,
        mode: "interactive",
        scope: scoped,
        depth: after?.depth ?? (samePage ? view.depth : undefined),
        maxChars: after?.max_chars ?? view?.maxChars ?? PAGE_TEXT_MAX_CHARS
      },
      { captureLearning }
    )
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
