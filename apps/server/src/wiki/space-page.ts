import type { CreateSpaceInput } from "@arden-hq/protocol/spaces"
import { spacePageSlug } from "@arden-hq/protocol/views"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"

import type {
  FreeSpacePage,
  PersistedSpace,
  SpaceStore,
  SpaceStoreError
} from "../persistence/spaces/store.js"
import type { MutationOperationIdentity } from "../persistence/tools/mutation-receipt.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "./authority.js"
import {
  DIRECTORY_CONTRACT_HEADINGS,
  PAGE_KIND,
  directorySections,
  pageKind,
  recordFolders
} from "./collections.js"
import { createPage } from "./commit-write-types.js"
import { wikiError, type WikiError } from "./errors.js"
import type { WikiChangeWriter, WikiChanges, WikiMutationMethods, WikiPlan } from "./page-change.js"
import { formatActivePage, namesTakenAt, parseValidPage, takesName } from "./page.js"
import { nameTakenBy, type Snapshot } from "./snapshot.js"
import {
  SPACE_PAGE_PLAN,
  activeSpaceBindings,
  bindingOwnsPath,
  freeSpacePage,
  planSpacePage,
  type SpaceBinding
} from "./space-index.js"

type SpacePageHome = "projects" | "areas"
export interface WikiSpacePageInput {
  readonly spaceId: string
  readonly home?: SpacePageHome
}
export const SPACE_PAGE_ENSURED = { kept: "kept", rebound: "rebound", created: "created" } as const
export type SpacePageEnsured =
  | {
      readonly kind: typeof SPACE_PAGE_ENSURED.kept | typeof SPACE_PAGE_ENSURED.rebound
      readonly space: PersistedSpace
    }
  | {
      readonly kind: typeof SPACE_PAGE_ENSURED.created
      readonly space: PersistedSpace
      readonly created: { readonly pageId: string; readonly path: string }
    }
export type SpaceRestore = {
  readonly kind: SpacePageEnsured["kind"] | "pageless"
  readonly space: PersistedSpace
}

const storageError = (message: string) => (cause: unknown) =>
  wikiError("create", "storage", message, { cause })
const spacePageWriter = (spaceRef: string, operation: "create" | "restore"): WikiChangeWriter => ({
  operation,
  actor: "user:space",
  origin: { kind: "space_page" },
  authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
  reason: `attach Memory page to Space ${spaceRef}`
})

export const ensureWikiSpacePage = Effect.fn("Wiki.ensureSpacePage")(function* (
  changes: WikiChanges,
  spaces: SpaceStore["Service"],
  input: WikiSpacePageInput
): Effect.fn.Return<SpacePageEnsured | undefined, WikiError> {
  const space = yield* spaces
    .get(input.spaceId)
    .pipe(Effect.mapError(storageError("Could not read the Space")))
  if (space === null) return undefined
  const { value: plan } = yield* changes.change(
    spacePageWriter(space.space_ref, "create"),
    Effect.fn("Wiki.planSpacePage")(function* (current): Effect.fn.Return<
      WikiPlan<{
        readonly kind: (typeof SPACE_PAGE_PLAN)[keyof typeof SPACE_PAGE_PLAN]
        readonly page: FreeSpacePage
      }>,
      WikiError
    > {
      const others = (yield* activeSpaceBindings(spaces).pipe(
        Effect.mapError(storageError("Could not read the Spaces' Memory pages"))
      )).filter((b) => b.space_id !== space.space_id)
      const p = planSpacePage(current.pages, space, others)
      return p.kind === SPACE_PAGE_PLAN.create
        ? yield* createSpacePage(current, others, {
            title: space.name,
            home: input.home ?? "areas"
          })
        : { writes: [], value: p }
    })
  )
  if (plan.kind === SPACE_PAGE_PLAN.keep) return { kind: "kept", space }
  const bound = yield* spaces
    .bindPage(space.space_id, plan.page)
    .pipe(Effect.mapError(storageError("Could not bind the Space's page")))
  if (bound === null) return undefined
  return plan.kind === SPACE_PAGE_PLAN.rebind
    ? { kind: "rebound", space: bound }
    : {
        kind: "created",
        space: bound,
        created: { pageId: plan.page.pageId, path: plan.page.pagePath }
      }
})

export const logNoSpacePage = (spaceId: string, error: WikiError): Effect.Effect<void> =>
  Effect.logWarning("A Space has no Memory page; the next start tries again", {
    spaceId,
    reason: error.reason,
    message: error.message
  })

export const restoreWikiSpace = Effect.fn("Wiki.restoreSpace")(function* (
  changes: WikiChanges,
  spaces: SpaceStore["Service"],
  spaceId: string
): Effect.fn.Return<SpaceRestore | null, WikiError | SpaceStoreError> {
  const space = yield* spaces.get(spaceId, true)
  if (space === null || space.archived_at === null) return null
  const bindings = yield* activeSpaceBindings(spaces)
  const plan = yield* changes.preview(spacePageWriter(space.space_ref, "restore"), (current) =>
    Effect.succeed({ writes: [], value: planSpacePage(current.pages, space, bindings) })
  )
  if (plan.kind !== SPACE_PAGE_PLAN.create) {
    const restored = yield* spaces.restore(spaceId, plan.page)
    return restored === null
      ? null
      : { kind: plan.kind === SPACE_PAGE_PLAN.keep ? "kept" : "rebound", space: restored }
  }
  const restored = yield* spaces.restore(spaceId, null)
  if (restored === null) return null
  return yield* ensureWikiSpacePage(changes, spaces, { spaceId }).pipe(
    Effect.map((ensured): SpaceRestore => ensured ?? { kind: "pageless", space: restored }),
    Effect.catch((error) =>
      logNoSpacePage(spaceId, error).pipe(
        Effect.as<SpaceRestore>({ kind: "pageless", space: restored })
      )
    )
  )
})

const createSpacePage = Effect.fn("Wiki.createSpacePage")(function* (
  current: Snapshot,
  others: ReadonlyArray<SpaceBinding>,
  input: { readonly title: string; readonly home: SpacePageHome }
): Effect.fn.Return<
  WikiPlan<{ readonly kind: "create"; readonly page: FreeSpacePage }>,
  WikiError
> {
  const title = input.title.trim()
  if (title.length === 0)
    return yield* wikiError("create", "invalid", "Space page title must not be empty")
  const { home } = input
  const dirPath = `${home}/README.md`
  const directory = current.wholeSet.find(
    (r) => r.resource.path.toLowerCase() === dirPath.toLowerCase()
  )
  const sections = directory === undefined ? undefined : directorySections(directory.page.body)
  if (
    nameTakenBy(current, dirPath, directory?.page.pageId) !== undefined ||
    others.some((b) => bindingOwnsPath(b, dirPath)) ||
    pageKind(recordFolders(current.wholeSet), dirPath).kind !== PAGE_KIND.knowledge ||
    (directory !== undefined &&
      (directory.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
        DIRECTORY_CONTRACT_HEADINGS.some((h) => !sections?.get(h))))
  )
    return yield* wikiError(
      "create",
      "blocked",
      `The ${home} folder must be an active, unowned collection with a valid folder contract`
    )
  const usedNames = namesTakenAt(current.wholeSet.map((r) => r.resource.path))
  const pageId = randomUUID()
  const base = spacePageSlug(title)
  let suffix = 1
  let path = `${home}/${base}.md`
  let free = freeSpacePage(others, { pageId, pagePath: path })
  while (takesName(usedNames, path) || free === undefined) {
    suffix += 1
    path = `${home}/${base}-${suffix}.md`
    free = freeSpacePage(others, { pageId, pagePath: path })
  }
  const heading = home === "areas" ? "Areas" : "Projects"
  const purpose =
    home === "areas"
      ? "Ongoing responsibilities, practices and Space context."
      : "Finite outcomes and their specific context, decisions and state."
  const dirId = randomUUID()
  const dirContent = formatActivePage({
    pageId: dirId,
    title: heading,
    body: `# ${heading}\n\n## Purpose\n\n${purpose}\n\n## Producers\n\nUsers and agents maintaining supported context.\n\n## Consumers\n\nChats and Spaces seeking relevant context.\n\n## Boundaries\n\nFinite outcomes belong in projects; reusable references belong in resources. Link to them instead of copying their state. Tasks own actions.\n\n## Retention\n\nKeep useful context; archive obsolete pages deliberately and preserve evidence.\n`
  })
  const content = formatActivePage({
    pageId,
    title,
    body: `# ${title}\n\n## Open loops\n\n## Related\n`
  })
  yield* parseValidPage("create", content, pageId)
  return {
    writes: [
      ...(directory === undefined ? [createPage(dirId, dirPath, dirContent)] : []),
      createPage(pageId, path, content)
    ],
    value: { kind: "create" as const, page: free }
  }
})

export const createSpaceWithPage = Effect.fn("Spaces.createWithPage")(function* (
  services: {
    readonly spaces: Pick<SpaceStore["Service"], "create">
    readonly wiki: Pick<WikiMutationMethods, "ensureSpacePage">
  },
  input: CreateSpaceInput,
  options: { readonly mutation?: MutationOperationIdentity; readonly home?: SpacePageHome } = {}
) {
  const space = yield* services.spaces.create(input, options.mutation)
  return yield* services.wiki
    .ensureSpacePage({
      spaceId: space.space_id,
      ...(options.home === undefined ? {} : { home: options.home })
    })
    .pipe(
      Effect.map((e) => e?.space ?? space),
      Effect.catch((error) => logNoSpacePage(space.space_id, error).pipe(Effect.as(space)))
    )
})
