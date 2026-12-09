import { PATH_SEGMENT } from "@arden-hq/revisions/effect"
import {
  ManagedFileRepository,
  managedFileRepositoryNodeLayer,
  type ManagedFileRepositoryOptions
} from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Context, Effect, Layer, Option, Scope } from "effect"
import { randomUUID } from "node:crypto"
import { readdir } from "node:fs/promises"
import { posix, resolve } from "node:path"

import { SpaceStore } from "../persistence/spaces/store.js"
import { WikiReadStore } from "../persistence/wiki-reads/store.js"
import { PROMPTS } from "../prompts/catalog.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { ServerLifecycle } from "../runtime/lifecycle.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY, type WikiLocationAuthority } from "./authority.js"
import { makeWikiCaptureMethods, type WikiCaptureMethods } from "./capture.js"
import {
  makeWikiChangeMethods,
  makeWikiHistoryMethods,
  makeWikiRestoreMethods,
  type WikiChangeMethods,
  type WikiHistoryMethods,
  type WikiRestoreMethods
} from "./change.js"
import { RULES_PAGE_PATH, RULES_PAGE_TITLE } from "./code-owned-pages.js"
import { IMPORTED_DIRECTORY, isImportedPath } from "./collections.js"
import { commitWiki, createPage } from "./commit.js"
import { updatePage, type WikiCommitPoint, type WikiWrite } from "./commit-write-types.js"
import {
  makeWikiContentStepMethods,
  type WikiContentStep,
  type WikiContentStepMethods
} from "./content-steps.js"
import { WIKI_ERROR_REASON, WikiError, mapRev, wikiError } from "./errors.js"
import { makeWikiForgetMethods, type WikiForgetMethods } from "./forgotten.js"
import { makeWikiListingMethods, type WikiListingMethods } from "./listing.js"
import {
  makeWikiMaintenanceMethods,
  type WikiMaintenancePreparation,
  type WikiMaintenancePrepareInput
} from "./maintenance.js"
import { makeOutsideEdits, type OutsideEditCheck, type OutsideEditState } from "./outside-edits.js"
import {
  directoryContract,
  directoryTitle,
  makeWikiChanges,
  makeWikiMutationMethods,
  writerOf,
  type WikiChanges,
  type WikiMutationMethods
} from "./page-change.js"
import {
  canonicalWikiPath,
  formatActivePage,
  formatWikiPage,
  namesTakenAt,
  normal,
  takesName
} from "./page.js"
import { makeWikiPublisher, WikiChangeSink } from "./publication.js"
import { makeWikiRenameMethods, type WikiRenameMethods } from "./rename.js"
import type { WikiCommitIdentity } from "./origin.js"
import type { Snapshot } from "./snapshot.js"

export type WikiRepositoryOptions = Pick<
  ManagedFileRepositoryOptions,
  "workingRoot" | "historyRoot"
>

const FOUNDATION_BODY = `# Memory

Personal knowledge: context, facts and decisions. Executable work lives in Tasks.
Create me.md when confirmed profile facts or cross-context preferences are available.

## Filing

${PROMPTS.memoryFilingRule}

Each directory README describes its purpose, producers, consumers, boundaries and retention.
For dated collections, add a Records section: filename convention, timezone, original source links
and how readers find records. The collection catalog derives from these contracts.
Keep indexes as navigation. Preserve dated evidence and link it from current claims;
editing a page does not make its facts newly verified. Distinguish separate cycles and subjects.
Keep unresolved conflicts explicit. Preserve page identity and history when reorganizing.

Filing rules do not grant permission to act. Application configuration, execution logs and
checkpoints stay in application storage. Add specialist directories only when a workflow needs them.
`

const initializeWikiFoundation = Effect.fn("Wiki.initializeFoundation")(function* (
  point: WikiCommitPoint,
  options: WikiRepositoryOptions
): Effect.fn.Return<void, WikiError> {
  if ((yield* mapRev(point.repository.currentRevision, "open")) !== null) return
  const entries = yield* Effect.tryPromise({
    try: () => readdir(options.workingRoot),
    catch: (cause) =>
      wikiError("open", "storage", "Could not read the Memory working folder", { cause })
  })
  const historyRoot = resolve(
    options.historyRoot ?? resolve(options.workingRoot, ".managed-history")
  )
  if (entries.some((entry) => resolve(options.workingRoot, entry) !== historyRoot)) return
  const pageId = randomUUID()
  yield* mapRev(
    commitWiki(
      point,
      {
        actor: "system",
        origin: { kind: "system", name: "wiki.foundation" },
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        reason: "Initialize personal Memory",
        expectedRevision: null
      },
      [
        createPage(
          pageId,
          "README.md",
          formatActivePage({ pageId, title: "Memory", body: FOUNDATION_BODY })
        )
      ]
    ),
    "open"
  )
})

export const createRulesPage = Effect.fn("Wiki.createRulesPage")(function* (
  point: WikiCommitPoint,
  body: string
): Effect.fn.Return<void, WikiError> {
  const pageId = randomUUID()
  const head = yield* mapRev(point.repository.currentRevision, "create")
  yield* mapRev(
    commitWiki(
      point,
      {
        actor: "user:external",
        origin: { kind: "user", via: "filesystem" },
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        reason: `move the standing rules into Memory as ${RULES_PAGE_PATH}`,
        expectedRevision: head
      },
      [
        createPage(
          pageId,
          RULES_PAGE_PATH,
          formatActivePage({ pageId, title: RULES_PAGE_TITLE, body })
        )
      ]
    ),
    "create",
    pageId
  )
})

type WikiShape = WikiListingMethods &
  WikiMutationMethods &
  WikiRestoreMethods &
  WikiCaptureMethods &
  WikiContentStepMethods &
  WikiHistoryMethods &
  WikiChangeMethods &
  WikiRenameMethods &
  WikiImportMethods &
  WikiForgetMethods & {
    readonly publishChanges: () => Effect.Effect<{ readonly queued: number }, WikiError>
    readonly createRulesPage: (body: string) => Effect.Effect<void, WikiError>
    readonly checkOutsideEdits: () => Effect.Effect<OutsideEditCheck, WikiError>
    readonly outsideEditState: (path: string) => OutsideEditState | undefined
    readonly prepareMaintenance: (
      input: WikiMaintenancePrepareInput
    ) => Effect.Effect<WikiMaintenancePreparation, WikiError>
  }

export class Wiki extends Context.Service<Wiki, WikiShape>()("@arden-hq/server/wiki/Wiki") {}

const make = Effect.fn("Wiki.make")(function* (
  options: WikiRepositoryOptions
): Effect.fn.Return<Wiki["Service"], WikiError, Scope.Scope | WikiChangeSink | SpaceStore> {
  const diagnostics = yield* Diagnostics
  const lifecycle = yield* ServerLifecycle
  yield* diagnostics.startupPhase("wiki_open_started")
  const changeSink = yield* WikiChangeSink
  const spaces = yield* SpaceStore
  const repository = yield* mapRev(
    Layer.build(
      managedFileRepositoryNodeLayer({
        ...options,
        onOpenPhase: (phase) => Effect.runSync(diagnostics.startupPhase(phase))
      })
    ).pipe(Effect.map(Context.get(ManagedFileRepository))),
    "open"
  )
  yield* diagnostics.startupPhase("wiki_repository_opened")
  const point: WikiCommitPoint = { repository, spaces }
  yield* initializeWikiFoundation(point, options)
  yield* diagnostics.startupPhase("wiki_foundation_ready")

  const publishChanges = yield* makeWikiPublisher(repository, changeSink, spaces)
  const publishSavedChanges = () =>
    publishChanges().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Saved Wiki changes await event publication", cause)
      )
    )
  const listing = makeWikiListingMethods(repository)
  const outsideEdits = makeOutsideEdits({ repository, spaces, snapshot: listing.snapshot })
  const notifyAfter =
    <Args extends readonly unknown[], Result>(
      op: (...args: Args) => Effect.Effect<Result, WikiError>
    ) =>
    (...args: Args) =>
      op(...args).pipe(Effect.mapError(outsideEdits.explain), Effect.tap(publishSavedChanges))

  const changes = makeWikiChanges(point, listing.read)
  const mutations = makeWikiMutationMethods(changes, spaces)
  const restores = makeWikiRestoreMethods(repository, changes)
  const capture = makeWikiCaptureMethods(repository)
  const rename = makeWikiRenameMethods(repository, changes)
  const imports = makeWikiImportMethods(changes)
  const contentSteps = makeWikiContentStepMethods(repository, changes)
  const forgetting = makeWikiForgetMethods(changes)
  const wikiReads = Option.getOrUndefined(yield* Effect.serviceOption(WikiReadStore))
  const maintenance = makeWikiMaintenanceMethods(repository, {
    commitPoint: point,
    wikiReads,
    pageTimes: listing.pageTimes,
    spaces
  })

  yield* diagnostics.startupPhase("wiki_ready")
  return Wiki.of({
    ...listing,
    ...makeWikiHistoryMethods(repository, listing.snapshot),
    ...makeWikiChangeMethods(repository),
    ...capture,
    publishChanges,
    createRulesPage: notifyAfter((body: string) => createRulesPage(point, body)),
    checkOutsideEdits: outsideEdits.check,
    outsideEditState: outsideEdits.state,
    prepareMaintenance: maintenance.prepare,
    create: notifyAfter(mutations.create),
    createMany: notifyAfter(mutations.createMany),
    createDirectory: notifyAfter(mutations.createDirectory),
    ensureSpacePage: notifyAfter(mutations.ensureSpacePage),
    ensureSpacePages: notifyAfter(mutations.ensureSpacePages),
    restoreSpace: (id) => mutations.restoreSpace(id).pipe(Effect.tap(publishSavedChanges)),
    publishReport: notifyAfter(mutations.publishReport),
    update: notifyAfter(mutations.update),
    archive: notifyAfter(mutations.archive),
    mergeInto: notifyAfter(mutations.mergeInto),
    restore: notifyAfter(restores.restore),
    contentToRestore: restores.contentToRestore,
    restoreArchived: notifyAfter(restores.restoreArchived),
    importReferencePages: notifyAfter(imports.importReferencePages),
    planForget: forgetting.planForget,
    forget: notifyAfter(forgetting.forget),
    planUndoForget: forgetting.planUndoForget,
    undoForget: notifyAfter(forgetting.undoForget),
    applyContentStep: <E>(step: WikiContentStep<E>) =>
      lifecycle.isAccepting()
        ? contentSteps.applyContentStep(step).pipe(
            Effect.mapError((e) => (e instanceof WikiError ? outsideEdits.explain(e) : e)),
            Effect.tap(publishSavedChanges)
          )
        : wikiError(
            "update",
            "blocked",
            `Memory content step ${step.name} runs only after the server is ready`
          ),
    planRename: rename.planRename,
    rename: notifyAfter(rename.rename)
  })
})

export const wikiLayer = (
  options: WikiRepositoryOptions
): Layer.Layer<Wiki, WikiError, WikiChangeSink | SpaceStore> => Layer.effect(Wiki, make(options))

interface WikiImportInput {
  readonly directories: ReadonlyArray<{ readonly path: string; readonly contract: string }>
  readonly pages: ReadonlyArray<{
    readonly path: string
    readonly title: string
    readonly body: string
  }>
  readonly authority: WikiLocationAuthority
  readonly commit: WikiCommitIdentity
}

export interface CommittedPage {
  readonly pageId: string
  readonly path: string
  readonly title: string
  readonly beforeVersion: string
  readonly afterVersion: string
}

interface WikiImportMethods {
  readonly importReferencePages: (input: WikiImportInput) => Effect.Effect<
    {
      readonly created: ReadonlyArray<string>
      readonly updated: ReadonlyArray<string>
      readonly unchanged: ReadonlyArray<string>
      readonly committed: ReadonlyArray<CommittedPage>
    },
    WikiError
  >
}

const makeWikiImportMethods = (changes: WikiChanges): WikiImportMethods => ({
  importReferencePages: Effect.fn("Wiki.importReferencePages")(function* (input: WikiImportInput) {
    if (input.authority._tag !== GLOBAL_WIKI_LOCATION_AUTHORITY._tag)
      return yield* wikiError("create", "blocked", "Only a chat outside Spaces imports notes")
    const paths = [
      ...input.directories.map((d) => `${d.path}/README.md`),
      ...input.pages.map((p) => p.path)
    ]
    const outside = paths.find(
      (p) => !isImportedPath(p) || !p.endsWith(".md") || canonicalWikiPath(p) !== p
    )
    if (outside !== undefined)
      return yield* wikiError(
        "create",
        "invalid",
        `Imported pages live under ${IMPORTED_DIRECTORY}/: ${outside}`
      )
    if (new Set(paths.map(normal)).size !== paths.length)
      return yield* wikiError("create", "invalid", "An import names one page twice")
    const invalid = input.directories.find((d) => directoryContract(d.contract) === undefined)
    if (invalid !== undefined)
      return yield* wikiError(
        "create",
        "invalid",
        `Directory contract is incomplete: ${invalid.path}`
      )
    return yield* changes
      .change(writerOf("create", input), (snapshot) => planImport(snapshot, input))
      .pipe(
        Effect.map(({ value, commit }) => ({
          ...value.result,
          committed: (commit?.commit.changes ?? []).flatMap((c) =>
            c.after === null
              ? []
              : [
                  {
                    pageId: c.after.resourceId,
                    path: c.after.path,
                    title:
                      value.titles.get(c.after.resourceId) ?? posix.basename(c.after.path, ".md"),
                    beforeVersion: c.before?.versionId ?? "absent",
                    afterVersion: c.after.versionId
                  }
                ]
          )
        })),
        Effect.retry({ while: (e) => e.reason === WIKI_ERROR_REASON.conflict, times: 4 })
      )
  })
})

const planImport = Effect.fn("Wiki.planImport")(function* (
  snapshot: Snapshot,
  input: WikiImportInput
) {
  const err = (msg: string, pageId?: string) =>
    wikiError("create", "blocked", msg, pageId === undefined ? undefined : { pageId })
  const byPath = new Map(snapshot.wholeSet.map((r) => [normal(r.resource.path), r]))
  const names = namesTakenAt(snapshot.wholeSet.map((r) => r.resource.path))
  const writes: Array<WikiWrite> = []
  const created: Array<string> = []
  const updated: Array<string> = []
  const unchanged: Array<string> = []
  const known = new Set<string>()
  const titles = new Map<string, string>()

  const create = (path: string, title: string, body: string) => {
    const pageId = randomUUID()
    titles.set(pageId, title)
    writes.push(createPage(pageId, path, formatActivePage({ pageId, title, body })))
    known.add(normal(posix.dirname(path)))
  }

  for (const directory of input.directories) {
    const readme = `${directory.path}/README.md`
    const contract = directoryContract(directory.contract) ?? directory.contract
    const parent = posix.dirname(directory.path)
    if (
      parent !== PATH_SEGMENT.current &&
      !known.has(normal(parent)) &&
      !byPath.has(normal(`${parent}/README.md`))
    )
      return yield* err(`Parent Memory folder does not exist: ${parent}`)
    const current = byPath.get(normal(readme))
    if (current === undefined) {
      if (takesName(names, readme))
        return yield* err(`Memory folder name already belongs to another page: ${directory.path}`)
      create(readme, directoryTitle(directory.path), contract)
      continue
    }
    if (current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
      return yield* err(`Imported directory is a redirect: ${readme}`, current.page.pageId)
    if (current.page.body.trimEnd() !== contract.trimEnd()) {
      titles.set(current.page.pageId, current.page.title)
      writes.push(updatePage(current.resource, formatWikiPage({ ...current.page, body: contract })))
    }
    known.add(normal(directory.path))
  }

  for (const page of input.pages) {
    const directory = posix.dirname(page.path)
    if (!known.has(normal(directory)))
      return yield* err(`Memory folder is not mapped: ${directory}`)
    const current = byPath.get(normal(page.path))
    if (current === undefined) {
      if (takesName(names, page.path))
        return yield* err(`Memory path or link name already exists: ${page.path}`)
      create(page.path, page.title, page.body)
      created.push(page.path)
    } else if (current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active) {
      return yield* err(`Imported page is a redirect: ${page.path}`, current.page.pageId)
    } else if (current.page.title === page.title && current.page.body.trim() === page.body.trim()) {
      unchanged.push(page.path)
    } else {
      titles.set(current.page.pageId, page.title)
      writes.push(
        updatePage(
          current.resource,
          formatWikiPage({ ...current.page, title: page.title, body: page.body })
        )
      )
      updated.push(page.path)
    }
  }
  return { writes, value: { titles, result: { created, updated, unchanged } } }
})
